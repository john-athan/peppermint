// Turns article and lens text into display blocks. It is a small
// markdown subset, the same one the article extractor writes: "## " and "### " headings, "- " list items, "> " quotes,
// **bold**, blank lines between blocks, ```chart fences holding a chart as JSON (shared/chart.ts), ```figure fences
// holding a figure (shared/figure.ts), and citation markers [3] that point at the article's numbered sources.
import { normalize, splitCharts, type Chart } from "../../shared/chart";
import { normalizeFigure, repair, type Figure } from "../../shared/figure";
/** A run of text: bold, or a citation (the numbers of the sources it rests on, with no text of its own). */
export type Run = { s: string; b?: boolean; c?: number[] };
export type LensBlock =
  | { t: "p"; s: string; runs: Run[] }
  | { t: "h"; level: 2 | 3; s: string }
  | { t: "ul"; items: Run[][]; s: string }
  | { t: "quote"; s: string; runs: Run[] }
  | { t: "chart"; s: string; chart: Chart | null; error: string | null }
  | { t: "figure"; s: string; figure: Figure }
  | { t: "chart-wait"; s: string };

const CITE = /\s?\[(\d{1,2}(?:\s*[,;]\s*\d{1,2})*)\]/g;
/** "**bold** text [2]" into runs; unbalanced markers stay as they are. Citations are read only in an article (an
 *  original text may carry footnote numbers of its own); neighbouring markers ([2][5]) become one. */
export function runs(s: string, cite = false): Run[] {
  const out: Run[] = [];
  const parts = s.split(/\*\*/);
  const push = (text: string, b: boolean) => {
    let last = 0;
    for (const m of cite ? text.matchAll(CITE) : []) {
      if (m.index! > last) out.push(b ? { s: text.slice(last, m.index), b } : { s: text.slice(last, m.index) });
      const ns = m[1].split(/[,;]/).map(n => Number(n.trim())).filter(n => n > 0);
      const prev = out[out.length - 1];
      if (prev?.c && m.index === last) prev.c.push(...ns.filter(n => !prev.c!.includes(n))); else out.push({ s: "", c: ns });
      last = m.index! + m[0].length;
    }
    if (last < text.length) out.push(b ? { s: text.slice(last), b } : { s: text.slice(last) });
  };
  if (parts.length % 2 === 0) { push(s, false); return out; }
  parts.forEach((p, i) => { if (p) push(p, i % 2 === 1); });
  return out;
}
/** The text of runs without the citation markers: what a sentence says, for digging into it. */
export const plain = (rs: Run[]) => rs.map(r => r.s).join("");

/** A source of an article, as the server numbered it: [n] in the text is sources[n - 1]. */
export type ArticleSource = { n: number; site: string; title: string; url: string; kind: string; story?: boolean };
/** A picture the article may show: {"type": "photo", "pic": n} is pictures[n - 1]. */
export type ArticlePicture = { src: string; caption: string; credit?: string };
/** The article's head lines (written before its prose): its sources, its pictures and the kind of piece it is. */
export function articleParts(text: string): { sources: ArticleSource[]; pictures: ArticlePicture[]; kicker: string; body: string } {
  let sources: ArticleSource[] = [], pictures: ArticlePicture[] = [], kicker = "";
  const lines = text.split("\n");
  let i = 0;
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith("@")) { if (l.trim() || i === lines.length - 1) break; continue; }
    // a head line still streaming in is not read yet
    if (i === lines.length - 1) return { sources, pictures, kicker, body: "" };
    try {
      if (l.startsWith("@sources ")) sources = JSON.parse(l.slice(9));
      else if (l.startsWith("@pictures ")) pictures = JSON.parse(l.slice(10));
    } catch {}
    // the kind of piece: "@kicker Explainer", or written as "@Explainer"
    const kk = /^@(?:kicker\s+)?(\S.{0,38})$/.exec(l.trim());
    if (kk && !/^(sources|pictures|thin|plan)\b/.test(kk[1])) kicker = kk[1].trim();
  }
  return { sources, pictures, kicker, body: lines.slice(i).join("\n") };
}

export function blocks(lens: string, text: string): LensBlock[] {
  const out: LensBlock[] = [];
  const { parts, open } = splitCharts(text);
  for (const part of parts) {
    if ("figure" in part) {
      const r = normalizeFigure(part.figure);
      if ("figure" in r) { out.push({ t: "figure", s: part.figure, figure: r.figure }); continue; }
      // a chart or map written in a figure fence is still a chart
      const c = normalize(repair(part.figure));
      if ("chart" in c) out.push({ t: "chart", s: part.figure, chart: c.chart, error: null });
      continue;
    }
    if ("chart" in part) { const r = normalize(part.chart); out.push("chart" in r ? { t: "chart", s: part.chart, chart: r.chart, error: null } : { t: "chart", s: part.chart, chart: null, error: r.error }); continue; }
    prose(part.text, out, lens === "article");
  }
  // a chart still streaming in waits behind the shimmer
  if (open) out.push({ t: "chart-wait", s: "" });
  return out;
}

function prose(text: string, out: LensBlock[], cite = false) {
  for (const chunk of text.split(/\n{2,}/)) {
    const lines = chunk.split("\n").map(l => l.trim()).filter(Boolean);
    let para: string[] = [], list: string[] = [];
    const flushPara = () => { if (para.length) { const s = para.join(" "); out.push({ t: "p", s, runs: runs(s, cite) }); para = []; } };
    const flushList = () => { if (list.length) { out.push({ t: "ul", items: list.map(l => runs(l, cite)), s: list.join("\n") }); list = []; } };
    for (const l of lines) {
      const h = /^(#{2,3})\s+(.+)$/.exec(l);
      const li = /^[-•*]\s+(.+)$/.exec(l);
      const q = /^>\s?(.*)$/.exec(l);
      if (h) { flushPara(); flushList(); out.push({ t: "h", level: h[1].length as 2 | 3, s: h[2].replace(/\*\*/g, "") }); }
      else if (li) { flushPara(); list.push(li[1]); }
      else if (q) { flushPara(); flushList(); out.push({ t: "quote", s: q[1], runs: runs(q[1], cite) }); }
      else { flushList(); para.push(l); }
    }
    flushPara(); flushList();
  }
  return out;
}

/** One key figure of the morning briefing: a number from a story, what it measures, and the story's {n}. */
export type Kpi = { value: string; unit: string; label: string; n: number | null };
const KPIS = /```kpis[ \t]*\n([\s\S]*?)\n```[ \t]*\n?/;
/** The briefing's ```kpis block (a JSON list Claude writes after the lead) and the text without it. A broken block
 *  is dropped, so it never shows as raw JSON. At most four figures. */
export function kpis(text: string): { kpis: Kpi[]; text: string } {
  const m = KPIS.exec(text);
  if (!m) return { kpis: [], text };
  let list: Kpi[] = [];
  const str = (v: unknown, max: number) => typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, max) : "";
  try {
    const raw = JSON.parse(m[1]);
    if (Array.isArray(raw)) list = raw.map((k: any) => ({ value: str(k?.value, 14), unit: str(k?.unit, 14), label: str(k?.label, 90), n: Number.isInteger(k?.n) ? k.n : null }))
      .filter(k => k.value && k.label).slice(0, 4);
  } catch {}
  return { kpis: list, text: text.slice(0, m.index) + text.slice(m.index + m[0].length) };
}
