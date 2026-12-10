// An article's figures as static HTML and SVG, for places without the app: the share page. The app draws and animates
// them (client/components/Figure.svelte); here each form is drawn once, at rest, at 640 wide, in the app's light
// palette (the share page is light only). Charts in an article go through chartSvg, as in the briefing email.
import { DURATION_TICKS, type Figure, type Tone } from "../shared/figure";
import { FONT, PAL } from "./chartsvg";

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
const INK: Record<Tone, string> = { accent: PAL.mint, warn: "#a8690a", muted: PAL.muted, lilac: "#8a5cd0", alert: "#c2405a" };
const W = 640;
// text width, roughly: enough to keep labels apart and inside the drawing
const tw = (s: string, size: number) => s.length * size * 0.55;
const fit = (s: string, size: number, room: number) => tw(s, size) <= room ? s : s.slice(0, Math.max(4, Math.floor(room / (size * 0.55)) - 1)).trimEnd() + "…";
// a wide drawing keeps a readable size on a phone and scrolls sideways in its own box; a narrow one (the flow) is
// drawn at its own width
// (dots carry no text, so the units grid simply shrinks)
const svg = (h: number, body: string, label: string, w = W, scroll = w >= W) => {
  const el = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w < W ? w : "100%"}"${scroll ? ` class="wide"` : ""} role="img" aria-label="${esc(label)}" font-family='${FONT}'>${body}</svg>`;
  return scroll ? `<div class="fig-scroll">${el}</div>` : el;
};
const t = (x: number, y: number, s: string, o: { size?: number; weight?: number; fill?: string; anchor?: string } = {}) =>
  `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${o.size ?? 12}" font-weight="${o.weight ?? 500}" fill="${o.fill ?? PAL.ink}"${o.anchor ? ` text-anchor="${o.anchor}"` : ""}>${esc(s)}</text>`;
const smart = (n: number) => Math.abs(n) >= 1000 ? n.toLocaleString("en-US", { maximumFractionDigits: 0 }) : String(+n.toFixed(2));

function timeline(f: Extract<Figure, { type: "timeline" }>, lang: string) {
  const L = 14, R = 14, span = W - L - R;
  const x = f.axis === "duration"
    ? (v: number) => L + span * (Math.log10(Math.max(v, f.from)) - Math.log10(f.from)) / (Math.log10(f.to) - Math.log10(f.from))
    : (v: number) => L + span * (v - f.from) / (f.to - f.from);
  const ticks = f.axis === "duration"
    ? DURATION_TICKS.filter(([v]) => v >= f.from * 0.999 && v <= f.to * 1.001).map(([v, l]) => ({ v, label: lang === "de" ? l.de : l.en }))
    : (() => { const step = [1, 2, 5, 10, 20, 25, 50, 100].find(s => (f.to - f.from) / s <= 7) ?? 100, out: { v: number; label: string }[] = []; for (let v = Math.ceil(f.from / step) * step; v <= f.to + 1e-9; v += step) out.push({ v, label: String(v) }); return out; })();
  let y = 0, body = "";
  for (const lane of f.lanes) {
    body += t(L, y + 14, lane.label, { size: 12.5, weight: 700 });
    y += 26;
    for (const s of lane.spans) {
      const x0 = x(s.from), x1 = Math.max(x0 + 6, x(s.to)), c = INK[s.tone];
      body += `<rect x="${x0.toFixed(1)}" y="${y}" width="${(x1 - x0).toFixed(1)}" height="14" rx="7" fill="${c}" opacity="${s.open ? 0.55 : 0.9}"/>`;
      body += t(Math.min(x0, W - R - tw(s.label, 11.5)), y + 28, s.label, { size: 11.5, weight: 650, fill: c });
      y += 40;
    }
    if (lane.marks.length) {
      // labels under their dot; one that would touch the previous one drops a row
      const rows: number[] = [];
      let tiers = 1, marks = "";
      const line = y + 8;
      for (const m of [...lane.marks].sort((a, b) => a.at - b.at)) {
        const mx = x(m.at), wd = Math.max(tw(m.label, 12), tw(m.sub, 11)) + 10;
        const anchor = mx < wd / 2 + L ? "start" : mx > W - R - wd / 2 ? "end" : "middle";
        const left = anchor === "start" ? mx - 4 : anchor === "end" ? mx - wd : mx - wd / 2;
        let tier = rows.findIndex(r => left > r);
        if (tier < 0) tier = rows.length;
        rows[tier] = left + wd; tiers = Math.max(tiers, tier + 1);
        const ly = line + 24 + tier * 32, c = INK[m.tone];
        if (tier) marks += `<line x1="${mx.toFixed(1)}" x2="${mx.toFixed(1)}" y1="${line + 8}" y2="${ly - 12}" stroke="${PAL.rule}"/>`;
        marks += `<circle cx="${mx.toFixed(1)}" cy="${line}" r="5.5" fill="${PAL.paper}" stroke="${c}" stroke-width="2.5"/>`;
        marks += t(mx, ly, m.label, { size: 12, weight: 750, fill: c, anchor }) + (m.sub ? t(mx, ly + 14, m.sub, { size: 11, fill: PAL.muted, anchor }) : "");
      }
      body += `<line x1="${L}" x2="${W - R}" y1="${line}" y2="${line}" stroke="${PAL.rule}" stroke-width="2"/>` + marks;
      y = line + 24 + tiers * 32;
    }
    y += 8;
  }
  const grid = ticks.map(k => `<line x1="${x(k.v).toFixed(1)}" x2="${x(k.v).toFixed(1)}" y1="0" y2="${y}" stroke="${PAL.rule}" stroke-dasharray="2 4"/>`).join("");
  // a tick near an edge leans inward, so its label stays inside the drawing
  const axis = ticks.map(k => { const kx = x(k.v), half = tw(k.label, 11) / 2; return t(kx, y + 16, k.label, { size: 11, fill: PAL.muted, anchor: kx - half < 2 ? "start" : kx + half > W - 2 ? "end" : "middle" }); }).join("");
  const now = f.now != null && f.now >= f.from && f.now <= f.to ? `<line x1="${x(f.now).toFixed(1)}" x2="${x(f.now).toFixed(1)}" y1="0" y2="${y}" stroke="#8a5cd0" stroke-dasharray="3 3"/>` + t(x(f.now) + 4, y - 4, lang === "de" ? "Heute" : "Today", { size: 10.5, weight: 700, fill: "#8a5cd0" }) : "";
  return svg(y + 24, grid + now + body + axis, f.title || "Timeline");
}

function units(f: Extract<Figure, { type: "units" }>, lang: string) {
  const v = f.views[0], of = f.of, cols = of <= 30 ? 10 : of <= 200 ? 20 : 30, cell = Math.min(24, (W - 8) / cols), rows = Math.ceil(of / cols);
  const shown = Math.min(of, Math.round(v.n * of / (v.of || of)));
  let dots = "";
  for (let i = 0; i < of; i++) dots += `<circle cx="${(i % cols) * cell + cell / 2}" cy="${Math.floor(i / cols) * cell + cell / 2}" r="${cell * 0.36}" fill="${i < shown ? INK[v.tone] : PAL.soft}"/>`;
  const h = rows * cell;
  // each view in words, as the app's readout: "17 of 100 firms · Completed or assessing"
  const lines = f.views.map(w => `<p class="fig-read"><b>${esc(smart(w.n))}</b> ${lang === "de" ? "von" : "of"} ${esc(smart(w.of || of))}${f.unit && f.unit !== "%" ? ` ${esc(f.unit)}` : ""} · ${esc(w.label)}${w.text ? `<br><span class="fig-sub">${esc(w.text)}</span>` : ""}</p>`).join("");
  return svg(h + 4, dots, f.title || "Units", W, false) + lines;
}

function change(f: Extract<Figure, { type: "change" }>) {
  const L = 150, R = 120, span = W - L - R, big = Math.max(...f.rows.flatMap(r => [r.a, r.b])), small = Math.min(...f.rows.map(r => Math.max(r.a, r.b)));
  // rows of very different size each get their own scale, as in the app
  const own = small > 0 && big / small > 8;
  let y = 30, body = t(L, 14, f.from, { size: 11.5, weight: 700, fill: PAL.muted }) + t(W - R, 14, f.to, { size: 11.5, weight: 700, fill: PAL.mint, anchor: "end" });
  for (const r of f.rows) {
    const max = (own ? Math.max(r.a, r.b) : big) * 1.05 || 1, xa = L + span * r.a / max, xb = L + span * r.b / max;
    body += t(0, y + 4, fit(r.label, 12.5, L - 12), { size: 12.5, weight: 650 });
    body += `<line x1="${xa.toFixed(1)}" x2="${xb.toFixed(1)}" y1="${y}" y2="${y}" stroke="${PAL.mint}" stroke-width="3"/><circle cx="${xa.toFixed(1)}" cy="${y}" r="6" fill="${PAL.paper}" stroke="${PAL.mint}" stroke-width="2.5"/><circle cx="${xb.toFixed(1)}" cy="${y}" r="6" fill="${PAL.mint}"/>`;
    const ratio = own && r.a > 0 ? ` (×${+(r.b / r.a).toFixed(1)})` : "";
    body += t(Math.max(xa, xb) + 12, y + 4, `${smart(r.a)} → ${smart(r.b)} ${f.unit}${ratio}`.trim(), { size: 11.5, weight: 700, fill: PAL.ink });
    y += 36;
  }
  return svg(y - 10, body, f.title || "Change");
}

function scale(f: Extract<Figure, { type: "scale" }>) {
  const items = [...f.items].sort((a, b) => b.value - a.value), max = items[0]?.value || 1, side = (v: number) => Math.max(4, 150 * Math.sqrt(v / max));
  let x = 0, body = "";
  const base = 160;
  for (const it of items) {
    const s = side(it.value), slot = Math.max(s, tw(it.label, 12), tw(`${smart(it.value)} ${f.unit}`, 12)) + 18;
    if (x + slot > W) break;
    body += `<rect x="${x}" y="${base - s}" width="${s}" height="${s}" rx="4" fill="${PAL.soft}" stroke="${PAL.mint}" stroke-width="1.5"/>`;
    body += t(x, base + 18, `${smart(it.value)} ${f.unit}`, { size: 12, weight: 750 }) + t(x, base + 33, it.label, { size: 11.5, fill: PAL.muted });
    x += slot;
  }
  return svg(base + 42, body, f.title || "Scale");
}

const FLOW_W = 340;
function flow(f: Extract<Figure, { type: "flow" }>) {
  // top to bottom, labels beside the arrows: it reads the same at every width
  const boxW = 230, boxH = 50, gap = f.back.some(Boolean) ? 64 : 50, n = f.steps.length;
  let body = "";
  f.steps.forEach((s, i) => {
    const y = i * (boxH + gap);
    body += `<rect x="1" y="${y + 1}" width="${boxW}" height="${boxH}" rx="12" fill="${PAL.bg}" stroke="${PAL.rule}"/>` + t(boxW / 2, y + (s.sub ? 22 : 30), s.name, { size: 13.5, weight: 800, anchor: "middle" }) + (s.sub ? t(boxW / 2, y + 38, fit(s.sub, 11, boxW - 16), { size: 11, fill: PAL.muted, anchor: "middle" }) : "");
    if (i < n - 1) {
      const y0 = y + boxH + 4, y1 = y + boxH + gap - 6, mid = (y0 + y1) / 2, two = !!(f.forward[i] && f.back[i]);
      body += `<line x1="26" x2="26" y1="${y0}" y2="${y1}" stroke="${PAL.mint}" stroke-width="2"/><path d="M21 ${y1 - 6} L26 ${y1} L31 ${y1 - 6}" fill="none" stroke="${PAL.mint}" stroke-width="2"/>`;
      if (f.forward[i]) body += t(62, mid + (two ? -4 : 4), fit(f.forward[i], 12.6, FLOW_W - 66), { size: 12, weight: 700, fill: PAL.mint });
      if (f.back[i]) body += `<line x1="44" x2="44" y1="${y1}" y2="${y0}" stroke="#8a5cd0" stroke-width="2"/><path d="M39 ${y0 + 6} L44 ${y0} L49 ${y0 + 6}" fill="none" stroke="#8a5cd0" stroke-width="2"/>` + t(62, mid + (two ? 13 : 4), fit(f.back[i], 12.6, FLOW_W - 66), { size: 12, weight: 700, fill: "#8a5cd0" });
    }
  });
  // as wide as its longest arrow label (bold text runs wider than the estimate), never wider than a phone's figure
  const labels = Math.max(0, ...[...f.forward, ...f.back].map(l => tw(l ?? "", 12.6)));
  return svg(n * boxH + (n - 1) * gap + 4, body, f.title || "Flow", Math.ceil(Math.min(FLOW_W, Math.max(boxW + 4, 62 + labels + 8))));
}

/** One figure as a card for the share page; a photo is left out (its picture belongs to the app's media). */
export function figureHtml(f: Figure, lang: string): string {
  let inner: string;
  switch (f.type) {
    case "timeline": inner = timeline(f, lang); break;
    case "units": inner = units(f, lang); break;
    case "change": inner = change(f); break;
    case "scale": inner = scale(f); break;
    case "flow": inner = flow(f); break;
    case "table": inner = `<div class="fig-scroll"><table><thead><tr>${f.columns.map(c => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${f.rows.map(r => `<tr>${r.map((c, i) => i ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`).join("")}</tr>`).join("")}</tbody></table></div>`; break;
    case "quote": return `<blockquote class="fig-quote"><p>${esc(f.text)}</p>${f.by ? `<cite>${esc(f.by)}</cite>` : ""}</blockquote>`;
    case "note": return `<aside class="fig-note">${f.title ? `<b>${esc(f.title)}</b>` : ""}<p>${esc(f.text)}</p></aside>`;
    default: return "";
  }
  return `<figure class="fig">${f.title ? `<h3>${esc(f.title)}</h3>` : ""}${f.sub ? `<p class="fig-sub">${esc(f.sub)}</p>` : ""}${inner}${f.note ? `<p class="fig-sub">${esc(f.note)}</p>` : ""}</figure>`;
}

export const FIGURE_STYLE = `.fig{margin:26px 0;padding:18px 20px;background:var(--paper);border:1px solid var(--rule);border-radius:18px;font-family:var(--sans)}.fig h3{margin:0 0 4px;font:750 16.5px/1.3 var(--sans)}.fig .fig-sub{margin:4px 0 10px;font-size:13px;color:var(--muted)}.fig svg{display:block;margin-top:10px;height:auto;max-width:100%}.fig svg.wide{min-width:560px;max-width:none}.fig .fig-read{margin:6px 0 0;font-size:13.5px}.fig-scroll{overflow-x:auto}.fig table{border-collapse:collapse;width:100%;font-size:14px}.fig th,.fig td{text-align:left;padding:8px 10px 8px 0;border-bottom:1px solid var(--rule);vertical-align:top}.fig thead th{font-size:11.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}.fig-quote{margin:26px 0;padding:4px 0 4px 18px;border-left:3px solid var(--mint)}.fig-quote p{font:600 20px/1.45 var(--serif);margin:0 0 6px}.fig-quote cite{font:600 13px var(--sans);color:var(--muted);font-style:normal}.fig-note{margin:26px 0;padding:14px 18px;border-radius:16px;background:var(--mint-soft);font-family:var(--sans)}.fig-note b{display:block;color:var(--mint);margin-bottom:4px}.fig-note p{margin:0}`;
