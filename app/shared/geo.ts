// Maps for charts: where the labels of a `"type": "map"` chart are, and the map drawn around them. The outlines are
// shared/geo.gen.json (tools/geo.ts builds it from Natural Earth): every country, and the states of Germany, Austria,
// Switzerland and the United States. A label that names one of those is coloured by its value; any other place (a
// city, a plant, a border crossing) comes with its own [lat, lon] in "places" and is drawn as a circle sized by its
// value. Layout only: <Chart> draws it in the app, server/chartsvg.ts for the email.
import { hi, type Chart } from "./chart";

export type Shape = { id: string; of?: string; n: string[]; at: [number, number]; p: number[][] };
export type Geo = { countries: Shape[]; regions: Shape[] };
type Hit = { kind: "area"; shape: Shape } | { kind: "point"; lon: number; lat: number };

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss")
  .replace(/^(kanton|canton|freistaat|bundesland|land|state of|free state of|freie und hansestadt|freie hansestadt)\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
// what news writes that the outlines' names do not say
const ALIAS: Record<string, string> = { usa: "US", "vereinigte staaten": "US", amerika: "US", america: "US", uk: "GB", grossbritannien: "GB", britain: "GB", england: "GB", "great britain": "GB",
  holland: "NL", "russische foderation": "RU", "volksrepublik china": "CN", turkei: "TR", turkiye: "TR", "south korea": "KR", sudkorea: "KR", "north korea": "KP", nordkorea: "KP",
  tschechien: "CZ", czechia: "CZ", "czech republic": "CZ", "elfenbeinkuste": "CI", "ivory coast": "CI", kongo: "CG", "dr kongo": "CD", eu: "" };

const cache = new WeakMap<Geo, Map<string, Shape[]>>();
function index(geo: Geo) {
  let m = cache.get(geo);
  if (m) return m;
  m = new Map();
  for (const s of [...geo.countries, ...geo.regions]) for (const n of s.n) { const k = norm(n); if (!k) continue; const list = m.get(k) ?? []; if (!list.includes(s)) list.push(s); m.set(k, list); }
  cache.set(geo, m);
  return m;
}
/** The shape or point each label stands for; null for a label the map does not know. A name that is both a country
 *  and a state (Georgia) is the state when other labels are states of the same country. */
export function resolve(geo: Geo, labels: string[], places: Record<string, [number, number]>): (Hit | null)[] {
  const ix = index(geo), byId = new Map(geo.countries.map(c => [c.id, c]));
  const cands = labels.map(l => {
    const p = places[l];
    if (p) return [{ kind: "point", lat: p[0], lon: p[1] } as Hit];
    const k = norm(l), alias = ALIAS[k];
    if (alias !== undefined) return alias && byId.get(alias) ? [{ kind: "area", shape: byId.get(alias)! } as Hit] : [];
    return (ix.get(k) ?? []).map(shape => ({ kind: "area", shape }) as Hit);
  });
  const regionsOf = new Set(cands.filter(c => c.length === 1 && c[0].kind === "area" && c[0].shape.of).map(c => (c[0] as any).shape.of));
  return cands.map(c => {
    if (c.length <= 1) return c[0] ?? null;
    return c.find(h => h.kind === "area" && h.shape.of && regionsOf.has(h.shape.of)) ?? c.find(h => h.kind === "area" && !h.shape.of) ?? c[0];
  });
}

/* ---------- projection ---------- */

const rings = (s: Shape) => s.p.map(r => { const out: [number, number][] = []; let x = 0, y = 0; for (let i = 0; i < r.length; i += 2) { x += r[i]; y += r[i + 1]; out.push([x / 100, y / 100]); } return out; });
const ringCache = new WeakMap<Shape, { rings: [number, number][][]; box: [number, number, number, number] }>();
function decoded(s: Shape) {
  let d = ringCache.get(s);
  if (!d) {
    const rs = rings(s); let a = Infinity, b = Infinity, c = -Infinity, e = -Infinity;
    for (const r of rs) for (const [x, y] of r) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > e) e = y; }
    if (!rs.length) { a = c = s.at[0] / 100; b = e = s.at[1] / 100; }
    d = { rings: rs, box: [a, b, c, e] }; ringCache.set(s, d);
  }
  return d;
}
// Equal Earth (Šavrič, Patterson, Jenny 2018) for a view of a large part of the world; plain degrees scaled by the
// cosine of the middle latitude for a country or a region, where it is indistinguishable and keeps north up
const A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796, M = Math.sqrt(3) / 2, R = Math.PI / 180;
function equalEarth(lon: number, lat: number): [number, number] {
  const t = Math.asin(M * Math.sin(lat * R)), t2 = t * t, t6 = t2 * t2 * t2;
  return [(2 * Math.sqrt(3) * lon * R * Math.cos(t)) / (3 * (9 * A4 * t6 * t2 + 7 * A3 * t6 + 3 * A2 * t2 + A1)), -(A4 * t6 * t2 * t + A3 * t6 * t + A2 * t2 * t + A1 * t)];
}

export type MapLayout = {
  w: number; h: number;
  /** the land around: countries, and states where the map is close enough to tell them apart */
  base: string[]; borders: string[];
  /** a labelled country or state, coloured by its value: `level` 0 (none) to 5 (largest); `neg` for a value below zero */
  areas: { d: string; i: number; level: number; neg: boolean; x: number; y: number; label?: string }[];
  points: { x: number; y: number; r: number; i: number; label?: string; anchor: "start" | "end" }[];
  /** the value classes, low to high, when areas carry values */
  legend: { level: number; from: number; to: number }[];
  missing: string[];
};

/** Lays out a map chart `w` pixels wide. `fmt` writes a value as the chart writes it; `tw` measures label text. */
export function mapLayout(geo: Geo, c: Chart, w: number, opt: { compact?: boolean; fmt: (v: number) => string; tw: (s: string) => number }): MapLayout {
  const hits = resolve(geo, c.labels, c.places);
  const vals = c.labels.map((_, i) => hi(c.series[0]?.values[i] ?? null));
  const missing = c.labels.filter((_, i) => !hits[i]);
  // the view: every labelled thing, with room around it; at least a few degrees around a country or state, so one
  // state still shows its neighbours, and about 25 km around places alone (the spots of one city)
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const h of hits) {
    if (!h) continue;
    const b = h.kind === "area" ? decoded(h.shape).box : [h.lon, h.lat, h.lon, h.lat];
    // a country spread over oceans (France with its islands, the US with Alaska) frames its main part
    const box = h.kind === "area" && (b[2] - b[0] > 60 || b[3] - b[1] > 40) && !h.shape.of ? mainBox(h.shape) : b;
    x0 = Math.min(x0, box[0]); y0 = Math.min(y0, box[1]); x1 = Math.max(x1, box[2]); y1 = Math.max(y1, box[3]);
  }
  if (!Number.isFinite(x0)) { x0 = -170; x1 = 180; y0 = -56; y1 = 78; }
  const onlyPoints = hits.every(h => !h || h.kind === "point");
  const minSpan = onlyPoints ? 0.35 : 4, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  if (x1 - x0 < minSpan) { x0 = cx - minSpan / 2; x1 = cx + minSpan / 2; }
  if (y1 - y0 < minSpan * 0.6) { y0 = cy - minSpan * 0.3; y1 = cy + minSpan * 0.3; }
  const padX = (x1 - x0) * 0.08, padY = (y1 - y0) * 0.1;
  x0 = Math.max(-180, x0 - padX); x1 = Math.min(180, x1 + padX); y0 = Math.max(-60, y0 - padY); y1 = Math.min(84, y1 + padY);
  const world = x1 - x0 > 70;
  const k = Math.cos(((y0 + y1) / 2) * R);
  const proj = world ? equalEarth : (lon: number, lat: number): [number, number] => [lon * R * k, -lat * R];
  // fit: the view's box in projected units decides the height, within limits that keep a map a map on a phone
  const corners = world ? [[x0, y0], [x1, y0], [x0, y1], [x1, y1], [x0, (y0 + y1) / 2], [x1, (y0 + y1) / 2], [cx, y0], [cx, y1]] : [[x0, y0], [x1, y1]];
  const pc = corners.map(([a, b]) => proj(a, b));
  let px0 = Math.min(...pc.map(p => p[0])), px1 = Math.max(...pc.map(p => p[0])), py0 = Math.min(...pc.map(p => p[1])), py1 = Math.max(...pc.map(p => p[1]));
  // spots in one city have no outlines around them to show: a flat strip is enough to tell where they lie
  const local = onlyPoints && x1 - x0 < 2;
  const maxH = opt.compact ? 200 : local ? Math.max(200, w * 0.5) : Math.min(460, Math.max(260, w * 0.9)), minH = opt.compact ? 140 : local ? 160 : 200;
  let s = w / (px1 - px0), h = (py1 - py0) * s;
  if (h > maxH) { s = maxH / (py1 - py0); h = maxH; const extra = (w / s - (px1 - px0)) / 2; px0 -= extra; px1 += extra; }
  if (h < minH) { const extra = (minH / s - (py1 - py0)) / 2; py0 -= extra; py1 += extra; h = minH; }
  const P = (lon: number, lat: number): [number, number] => { const [a, b] = proj(lon, lat); return [(a - px0) * s, (b - py0) * s]; };
  const viewLon: [number, number] = [x0 - (x1 - x0), x1 + (x1 - x0)], viewLat: [number, number] = [y0 - (y1 - y0), y1 + (y1 - y0)];
  const inView = (b: number[]) => b[2] >= viewLon[0] && b[0] <= viewLon[1] && b[3] >= viewLat[0] && b[1] <= viewLat[1];
  const path = (sh: Shape) => decoded(sh).rings.map(r => {
    let d = "", last = "";
    for (const [lon, lat] of r) { const [x, y] = P(lon, lat); const q = `${x.toFixed(1)},${y.toFixed(1)}`; if (q !== last) d += (d ? "L" : "M") + q; last = q; }
    return d + "Z";
  }).join("");

  const base: string[] = [], borders: string[] = [];
  for (const sh of geo.countries) if (sh.p.length && inView(decoded(sh).box)) base.push(path(sh));
  // states show as thin lines once the map is about one country wide
  if (x1 - x0 < 30) for (const sh of geo.regions) if (inView(decoded(sh).box)) borders.push(path(sh));

  // value classes: five equal steps from zero to the largest value (by size, so a loss colours like a gain, in its own hue)
  const areaVals = hits.map((h, i) => h?.kind === "area" ? vals[i] : null).filter((v): v is number => v != null);
  const top = Math.max(0, ...areaVals.map(Math.abs));
  const level = (v: number | null) => v == null || !top ? 0 : Math.max(1, Math.ceil((Math.abs(v) / top) * 5 - 1e-9));
  const legend = top ? [1, 2, 3, 4, 5].map(l => ({ level: l, from: (top * (l - 1)) / 5, to: (top * l) / 5 })) : [];
  const fewAreas = hits.filter(h => h?.kind === "area").length <= 8;
  const areas: MapLayout["areas"] = [];
  hits.forEach((hh, i) => {
    if (hh?.kind !== "area") return;
    const [x, y] = P(hh.shape.at[0] / 100, hh.shape.at[1] / 100);
    const b = decoded(hh.shape).box, [bx0] = P(b[0], b[1]), [bx1] = P(b[2], b[1]);
    const text = vals[i] != null ? opt.fmt(vals[i]!) : "";
    const label = !opt.compact && fewAreas && text && opt.tw(text) + 6 < Math.abs(bx1 - bx0) ? text : undefined;
    areas.push({ d: hh.shape.p.length ? path(hh.shape) : "", i, level: level(vals[i]), neg: (vals[i] ?? 0) < 0, x, y, label });
  });

  // circles: area by value, the largest 22 px across a phone map (14 on a card); a place without a value is a dot
  const pv = hits.map((h, i) => h?.kind === "point" ? vals[i] : null);
  const pmax = Math.max(0, ...pv.map(v => Math.abs(v ?? 0)));
  const rMax = opt.compact ? 14 : Math.min(26, Math.max(16, w / 26));
  const order = hits.map((_, i) => i).filter(i => hits[i]?.kind === "point" || (hits[i]?.kind === "area" && !(hits[i] as any).shape.p.length))
    .sort((a, b) => Math.abs(vals[b] ?? 0) - Math.abs(vals[a] ?? 0));
  const points: MapLayout["points"] = order.map(i => {
    const hh = hits[i]!, v = vals[i];
    const [x, y] = hh.kind === "point" ? P(hh.lon, hh.lat) : P(hh.shape.at[0] / 100, hh.shape.at[1] / 100);
    return { x, y, r: v != null && pmax ? Math.max(4, Math.sqrt(Math.abs(v) / pmax) * rMax) : 4.5, i, anchor: "start" as "start" | "end", label: undefined as string | undefined };
  });
  // the name (and value) beside each circle, on the side with room, when it covers no other circle or label;
  // the largest first, so they keep theirs when it is crowded
  type Rect = { x0: number; x1: number; y0: number; y1: number };
  const circles: Rect[] = points.map(p => ({ x0: p.x - p.r, x1: p.x + p.r, y0: p.y - p.r, y1: p.y + p.r }));
  const labels: Rect[] = [];
  const clear = (b: Rect, t: Rect) => b.x1 < t.x0 || b.x0 > t.x1 || b.y1 < t.y0 || b.y0 > t.y1;
  points.forEach((p, k) => {
    const v = vals[p.i];
    const text = opt.compact && order.length > 3 ? "" : `${c.labels[p.i]}${v != null ? ` ${opt.fmt(v)}` : ""}`;
    if (!text) return;
    const tW = opt.tw(text);
    const side = (right: boolean) => ({ right, x0: right ? p.x + p.r + 3 : p.x - p.r - 3 - tW, x1: right ? p.x + p.r + 3 + tW : p.x - p.r - 3, y0: p.y - 8, y1: p.y + 6 });
    const box = [side(true), side(false)].find(b => b.x0 >= 0 && b.x1 <= w && labels.every(t => clear(b, t)) && circles.every((t, j) => j === k || clear(b, t)));
    if (!box) return;
    labels.push(box); p.label = text; p.anchor = box.right ? "start" : "end";
  });
  // the largest circles drawn first, so a small one on top of a big one can still be pointed at
  return { w, h: Math.round(h), base, borders, areas, points, legend, missing };
}

/** The main part of a far-flung country: the box of its largest ring. */
function mainBox(sh: Shape): [number, number, number, number] {
  const rs = decoded(sh).rings;
  let best = rs[0], ar = -1;
  for (const r of rs) { let a = 0; for (let i = 0; i < r.length; i++) { const p = r[i], q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } if (Math.abs(a) > ar) { ar = Math.abs(a); best = r; } }
  let a = Infinity, b = Infinity, c = -Infinity, e = -Infinity;
  for (const [x, y] of best ?? []) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > e) e = y; }
  return [a, b, c, e];
}
