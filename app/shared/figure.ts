// Figures: the article's visual anchors beyond charts, as a few lines of JSON that Claude writes and the reader draws
// (client/components/Figure.svelte). The beauty lives in the drawing, designed once; the writer only picks the form
// that answers the section's question and fills in data, labels and the numbers of the sources it rests on:
//
//   ```figure
//   {"type": "units", "title": "...", "of": 610, "unit": "firms", "views": [{"label": "Ready", "n": 102}], "cite": [2]}
//   ```
//
//   timeline  when things happen and how long they last: lanes of spans (bands) and marks (moments), on a year axis or
//             on a log axis of durations in hours (1 hour to years), so hours and years fit one picture
//   units     how many of a whole: one dot per unit (or per percent), several views to switch between
//   change    what moves from one point to another (a quota in 2030 and 2040, a price before and after)
//   flow      who passes what to whom: steps in a row, what goes forward and what comes back
//   scale     how big compared to what: areas drawn to scale
//   table     a few rows that must be read across (a checklist, a comparison of rules)
//   quote     a pull quote, word for word from the material
//   photo     a picture from the story's list of pictures, by its number
//   note      what this means for the reader, set apart from the story
// This module checks a spec and turns it into one shape; nothing here draws.

export type Tone = "accent" | "warn" | "muted" | "lilac" | "alert";
const TONES: Tone[] = ["accent", "warn", "muted", "lilac", "alert"];
export type Span = { from: number; to: number; label: string; tone: Tone; size: number; open: boolean };
export type Mark = { at: number; label: string; sub: string; tone: Tone };
export type Lane = { label: string; spans: Span[]; marks: Mark[] };
export type View = { label: string; n: number; of: number; text: string; tone: Tone };
export type Figure = { title: string; sub: string; note: string; cite: number[] } & (
  | { type: "timeline"; axis: "year" | "duration"; from: number; to: number; now: number | null; lanes: Lane[] }
  | { type: "units"; of: number; unit: string; views: View[] }
  | { type: "change"; from: string; to: string; unit: string; rows: { label: string; a: number; b: number }[] }
  | { type: "flow"; steps: { name: string; sub: string }[]; forward: string[]; back: string[] }
  | { type: "scale"; unit: string; items: { label: string; value: number; sub: string }[] }
  | { type: "table"; columns: string[]; rows: string[][] }
  | { type: "quote"; text: string; by: string }
  | { type: "photo"; pic: number; caption: string }
  | { type: "note"; text: string }
);
export type FigureType = Figure["type"];
export const FIGURE_TYPES: FigureType[] = ["timeline", "units", "change", "flow", "scale", "table", "quote", "photo", "note"];

// a figure lists its sources in "cite"; a marker the writer left in its text ("Request [1]") is dropped
const str = (v: unknown, max = 160) => typeof v === "string" || typeof v === "number" ? String(v).replace(/\s?\[\d{1,2}(?:\s*[,;]\s*\d{1,2})*\]/g, "").replace(/\s+/g, " ").trim().slice(0, max) : "";
const num = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null;
const tone = (v: unknown, d: Tone = "accent"): Tone => TONES.includes(v as Tone) ? v as Tone : d;
const list = (v: unknown, max: number): any[] => Array.isArray(v) ? v.slice(0, max) : [];

/** Durations on a log axis are hours; the writer may also give them as "72h", "14d", "3w", "6mo", "2y". */
export function hours(v: unknown): number | null {
  const n = num(v);
  if (n != null) return n;
  const m = /^\s*([\d.]+)\s*(h|d|w|mo|y)\s*$/i.exec(String(v ?? ""));
  if (!m) return null;
  return Number(m[1]) * { h: 1, d: 24, w: 168, mo: 730, y: 8760 }[m[2].toLowerCase() as "h"]!;
}

/** The slips a writer makes in otherwise sound JSON: citations written as in prose ("cite": [1][2]) and a trailing
 *  comma before a closing bracket. */
export const repair = (s: string) => s
  .replace(/("cite"\s*:\s*)((?:\[\s*\d+(?:\s*,\s*\d+)*\s*\]\s*){2,})/g, (_, k, v) => `${k}[${v.match(/\d+/g)!.join(",")}]`)
  .replace(/,\s*([}\]])/g, "$1");

/** Parses and checks a spec: the figure, or why it cannot be drawn (it is then left out of the article). */
export function normalizeFigure(input: unknown): { figure: Figure } | { error: string } {
  let s: any = input;
  if (typeof input === "string") { try { s = JSON.parse(repair(input)); } catch (e) { return { error: `Not valid JSON: ${(e as Error).message}` }; } }
  if (!s || typeof s !== "object" || Array.isArray(s)) return { error: "A figure is a JSON object." };
  const base = { title: str(s.title, 120), sub: str(s.sub ?? s.subtitle, 200), note: str(s.note, 300), cite: list(s.cite, 8).map(num).filter((n): n is number => n != null && n > 0 && Number.isInteger(n)) };
  switch (s.type) {
    case "timeline": {
      const axis = s.axis === "duration" ? "duration" : "year";
      const at = axis === "duration" ? hours : num;
      const lanes: Lane[] = list(s.lanes, 6).map((l: any) => ({
        label: str(l?.label, 80),
        spans: list(l?.spans, 6).flatMap((x: any) => { const a = at(x?.from), b = at(x?.to); return a != null && b != null && b > a ? [{ from: a, to: b, label: str(x.label, 90), tone: tone(x.tone), size: Math.max(0.08, Math.min(1, num(x.size) ?? 0.35)), open: !!x.open }] : []; }),
        marks: list(l?.marks, 8).flatMap((x: any) => { const a = at(x?.at); return a != null ? [{ at: a, label: str(x.label, 40), sub: str(x.sub, 60), tone: tone(x.tone) }] : []; }),
      })).filter(l => l.spans.length || l.marks.length);
      if (!lanes.length) return { error: "A timeline needs lanes with spans or marks." };
      const vals = lanes.flatMap(l => [...l.spans.flatMap(x => [x.from, x.to]), ...l.marks.map(m => m.at)]);
      let from = at(s.from) ?? Math.min(...vals), to = at(s.to) ?? Math.max(...vals);
      if (axis === "duration") { from = Math.max(from, 0.25); to = Math.max(to, from * 10); }
      if (!(to > from)) return { error: "A timeline needs a range." };
      const now = num(s.now);
      return { figure: { ...base, type: "timeline", axis, from, to, now: now != null && now >= from && now <= to ? now : null, lanes } };
    }
    case "units": {
      const of = Math.round(num(s.of) ?? 100);
      if (of < 2 || of > 1200) return { error: "units: \"of\" is the whole, 2 to 1200." };
      const views: View[] = list(s.views, 6).flatMap((v: any) => {
        const n = num(v?.n), vo = Math.round(num(v?.of) ?? of);
        return n != null && n >= 0 && n <= vo && vo <= of ? [{ label: str(v.label, 40), n: Math.round(n), of: vo, text: str(v.text, 160), tone: tone(v.tone) }] : [];
      });
      if (!views.length) return { error: "units needs views with n of the whole." };
      return { figure: { ...base, type: "units", of, unit: str(s.unit, 30), views } };
    }
    case "change": {
      const rows = list(s.rows, 10).flatMap((r: any) => { const a = num(r?.a), b = num(r?.b); return a != null && b != null ? [{ label: str(r.label, 60), a, b }] : []; });
      if (!rows.length) return { error: "change needs rows with a and b." };
      return { figure: { ...base, type: "change", from: str(s.from, 20) || "Before", to: str(s.to, 20) || "After", unit: str(s.unit, 12), rows } };
    }
    case "flow": {
      const steps = list(s.steps, 5).map((x: any) => typeof x === "string" ? { name: str(x, 40), sub: "" } : { name: str(x?.name, 40), sub: str(x?.sub, 60) }).filter(x => x.name);
      if (steps.length < 2) return { error: "flow needs two to five steps." };
      const gaps = (v: unknown) => list(v, steps.length - 1).map(x => str(x, 40)).concat(Array(steps.length).fill("")).slice(0, steps.length - 1);
      return { figure: { ...base, type: "flow", steps, forward: gaps(s.forward), back: Array.isArray(s.back) ? gaps(s.back) : [] } };
    }
    case "scale": {
      const items = list(s.items, 5).flatMap((x: any) => { const v = num(x?.value); return v != null && v > 0 ? [{ label: str(x.label, 50), value: v, sub: str(x.sub, 60) }] : []; });
      if (items.length < 2) return { error: "scale needs two to five items with values." };
      return { figure: { ...base, type: "scale", unit: str(s.unit, 16), items } };
    }
    case "table": {
      const columns = list(s.columns, 5).map(c => str(c, 40));
      const rows = list(s.rows, 12).map((r: any) => list(r, columns.length).map(c => str(c, 240))).filter(r => r.some(Boolean));
      if (columns.length < 2 || !rows.length) return { error: "table needs two to five columns and rows." };
      return { figure: { ...base, type: "table", columns, rows: rows.map(r => r.concat(Array(columns.length).fill("")).slice(0, columns.length)) } };
    }
    case "quote": {
      const text = str(s.text, 400).replace(/^["“„”]+|["“”]+$/g, "");
      if (!text) return { error: "quote needs text." };
      return { figure: { ...base, type: "quote", text, by: str(s.by, 120) } };
    }
    case "photo": {
      const pic = num(s.pic);
      if (pic == null || pic < 1) return { error: "photo needs pic, the number of a picture." };
      return { figure: { ...base, type: "photo", pic: Math.round(pic), caption: str(s.caption, 240) } };
    }
    case "note": {
      const text = str(s.text, 700);
      if (!text) return { error: "note needs text." };
      return { figure: { ...base, type: "note", text } };
    }
  }
  return { error: `Unknown figure type ${JSON.stringify(s.type)}.` };
}

/** Ticks of a log duration axis: the round durations people think in. */
export const DURATION_TICKS: [number, { en: string; de: string }][] = [
  [1, { en: "1 hour", de: "1 Stunde" }], [24, { en: "1 day", de: "1 Tag" }], [168, { en: "1 week", de: "1 Woche" }],
  [730, { en: "1 month", de: "1 Monat" }], [8760, { en: "1 year", de: "1 Jahr" }], [87600, { en: "10 years", de: "10 Jahre" }],
];
