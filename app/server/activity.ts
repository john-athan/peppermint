// The activity feed: what a reader did on one day and what peppermint made for them, for themselves and for a program they gave an `activity` token
// (docs/backend.md, "Activity feed"). Read-only. It also holds what the feed needs kept: the time the app was in use,
// and a small append-only log of what would otherwise leave no trace (removals, draft edits, a cleared history).
import { db, now } from "./db";
import { slotNow } from "./palate";
import { readFields } from "./body";

/* ---------- days (Europe/Berlin, as slotNow has them) ---------- */
const HOUR = 3600_000;
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10);
/** The instant a Berlin day begins: UTC midnight less one hour in winter, two in summer. */
const startOf = (day: string) => {
  const utc = Date.parse(`${day}T00:00:00Z`);
  return slotNow(new Date(utc - 2 * HOUR)).day === day ? utc - 2 * HOUR : utc - HOUR;
};
export const dayRange = (day: string): [number, number] => [startOf(day), startOf(shift(day, 1))];
const validDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && shift(d, 0) === d;

/** A story's title as lists of the past show it: the English one for a story in another language. */
export const englishTitle = (lang: unknown, title: string, titleEn: string | null) => lang && lang !== "en" && titleEn ? titleEn : title;

/* ---------- what gets written down ---------- */
type Kind = "source" | "rule" | "saved" | "draft" | "share" | "draft_changed" | "cleared";
export function logActivity(owner: number, kind: Kind, name: string, ref: number | null = null) {
  db.query("INSERT INTO activity_log (owner_id, kind, ref, name, at) VALUES (?, ?, ?, ?, ?)").run(owner, kind, ref, name.slice(0, 200), now());
}
const storyTitle = (id: number) => {
  const s = db.query("SELECT title, title_en, lang FROM stories WHERE id = ?").get(id) as { title: string; title_en: string | null; lang: string | null } | null;
  return s ? englishTitle(s.lang, s.title, s.title_en) : "A story";
};
/** Takes a story off the reading list; the only place a pin is deleted by hand. */
export function unsave(owner: number, storyId: number) {
  if (db.query("DELETE FROM pins WHERE owner_id = ? AND story_id = ?").run(owner, storyId).changes) logActivity(owner, "saved", storyTitle(storyId));
}
export function stopShare(owner: number, storyId: number) {
  if (db.query("DELETE FROM shares WHERE owner_id = ? AND story_id = ?").run(owner, storyId).changes) logActivity(owner, "share", storyTitle(storyId));
}
/** One entry per draft and day, under the title it has now. */
export function draftChanged(owner: number, id: number, title: string) {
  db.query("DELETE FROM activity_log WHERE owner_id = ? AND kind = 'draft_changed' AND ref = ? AND at >= ?").run(owner, id, startOf(slotNow().day));
  logActivity(owner, "draft_changed", title || "Untitled", id);
}
/** Forgets the history, the time in the app and the log. What stays is that it was cleared, so that wiping is not a
 *  way to leave no trace. Returns how many history entries went. */
export function clearHistory(owner: number): number {
  return db.transaction(() => {
    const n = db.query("DELETE FROM signals WHERE owner_id = ?").run(owner).changes;
    const rest = db.query("DELETE FROM usage WHERE owner_id = ?").run(owner).changes
      + db.query("DELETE FROM activity_log WHERE owner_id = ? AND kind != 'cleared'").run(owner).changes;
    if (n + rest) logActivity(owner, "cleared", String(n));
    return n;
  })();
}

/* ---------- time in the app ---------- */
export const REPORT_MAX = 5 * 60_000;
/** One report from a browser (client/lib/usage.ts), counted on the day it arrives. Nonsense is ignored. */
export function addUsage(owner: number, ms: unknown) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 1) return;
  db.query(`INSERT INTO usage (owner_id, day, ms) VALUES (?, ?, ?)
    ON CONFLICT(owner_id, day) DO UPDATE SET ms = min(86400000, ms + excluded.ms)`).run(owner, slotNow().day, Math.min(REPORT_MAX, Math.round(ms)));
}
/** Everything kept here about a reader, for the history export. */
export const activityExport = (owner: number) => ({
  usage: db.query("SELECT day, ms FROM usage WHERE owner_id = ? ORDER BY day").all(owner) as { day: string; ms: number }[],
  log: (db.query("SELECT kind, name, at FROM activity_log WHERE owner_id = ? ORDER BY at, id").all(owner) as { kind: string; name: string; at: number }[])
    .map(r => ({ ...r, at: new Date(r.at).toISOString() })),
});

/* ---------- the feed ---------- */
export type ActivityLine = { text: string; n: number; items: string[] };
export type Activity = { app: "peppermint"; day: string; minutes: number | null; lines: ActivityLine[]; alerts: string[] };

const ITEMS = 5, WIDTH = 90;
const item = (s: string, tail = "") => {
  const chars = [...s.replace(/\s+/g, " ").trim()], room = WIDTH - tail.length;
  return (chars.length > room ? `${chars.slice(0, room - 1).join("").trimEnd()}…` : chars.join("")) + tail;
};
const DUG: Record<string, string> = { true: "Is it true", data: "The data behind it", who: "Who said it", explain: "Explain" };

export function activity(owner: number, day: string): Activity {
  const [from, to] = dayRange(day);
  const within = <T>(sql: string) => db.query(sql).all(owner, from, to) as T[];
  const lines: ActivityLine[] = [];
  const add = (text: string, names: string[], n = names.length) => { if (n) lines.push({ text, n, items: names.slice(0, ITEMS).map(x => item(x)) }); };

  // what the history holds, folded into one record per story
  type S = { title: string; opened: boolean; seen: boolean; read: boolean; ms: number; verdict: "liked" | "disliked" | null; saved: boolean };
  const stories = new Map<number, S>();
  for (const r of within<{ story_id: number; kind: string; meta: string; title: string; title_en: string | null; tags: string }>(
    `SELECT s.story_id, s.kind, s.meta, st.title, st.title_en, st.tags FROM signals s JOIN stories st ON st.id = s.story_id
     WHERE s.owner_id = ? AND s.at >= ? AND s.at < ? ORDER BY s.at, s.id`)) {
    const s = stories.get(r.story_id) ?? stories.set(r.story_id, { title: englishTitle(JSON.parse(r.tags || "{}").lang, r.title, r.title_en), opened: false, seen: false, read: false, ms: 0, verdict: null, saved: false }).get(r.story_id)!;
    if (r.kind === "open") s.opened = true;
    if (r.kind === "seen") s.seen = true;
    if (r.kind === "read") s.read = true;
    if (r.kind === "dwell") s.ms += Number(JSON.parse(r.meta || "{}").ms) || 0;
    // the last word on a story counts; a duel is a forced choice between two, so it is neither
    if (r.kind === "more" || r.kind === "rescue") s.verdict = "liked";
    if (r.kind === "less" || r.kind === "hide") s.verdict = "disliked";
    if (r.kind === "unhide") s.verdict = null;
    if (r.kind === "pin") s.saved = true;
  }
  const all = [...stories.values()], titles = (f: (s: S) => boolean) => all.filter(f).map(s => s.title);
  const wasRead = (s: S) => s.read || s.ms >= 25_000;
  const read = all.filter(wasRead).sort((a, b) => b.ms - a.ms);
  if (read.length) lines.push({ text: "Stories read", n: read.length, items: read.slice(0, ITEMS).map(s => item(s.title, s.ms >= 60_000 ? ` (${Math.floor(s.ms / 60_000)} min)` : "")) });
  add("Stories opened, not read", titles(s => s.opened && !wasRead(s)));
  add("Stories seen in passing", [], all.filter(s => s.seen && !s.opened && !wasRead(s)).length);
  add("Liked", titles(s => s.verdict === "liked"));
  add("Disliked or hidden", titles(s => s.verdict === "disliked"));
  add("Saved", titles(s => s.saved));

  const storyNames = (sql: string) => within<{ title: string; title_en: string | null; lang: string | null }>(sql).map(r => englishTitle(r.lang, r.title, r.title_en));
  const names = (sql: string) => within<{ name: string }>(sql).map(r => r.name);
  add("Followed", storyNames(`SELECT st.title, st.title_en, st.lang FROM follows f JOIN stories st ON st.id = f.story_id
    WHERE f.owner_id = ? AND f.via = 'follow' AND f.at >= ? AND f.at < ? ORDER BY f.at`));
  const asked = [
    ...within<{ q: string; at: number }>("SELECT q, created_at AS at FROM asks WHERE owner_id = ? AND created_at >= ? AND created_at < ?"),
    ...within<{ kind: string; sentence: string; q: string; at: number }>("SELECT kind, sentence, q, created_at AS at FROM digs WHERE owner_id = ? AND created_at >= ? AND created_at < ?")
      .map(d => ({ q: d.kind === "ask" ? d.q : `${DUG[d.kind] ?? d.kind}: ${d.sentence}`, at: d.at })),
  ].sort((a, b) => a.at - b.at);
  add("Questions asked", asked.map(a => a.q));
  add("Research started", names("SELECT title AS name FROM tasks WHERE owner_id = ? AND kind = 'dossier' AND created_at >= ? AND created_at < ? ORDER BY created_at"));
  add("Investigations", names("SELECT coalesce(nullif(title, ''), nullif(note, ''), 'Untitled') AS name FROM investigations WHERE owner_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at"));

  const logged = new Map<string, string[]>();
  for (const r of within<{ kind: string; name: string }>("SELECT kind, name FROM activity_log WHERE owner_id = ? AND at >= ? AND at < ? ORDER BY at, id"))
    (logged.get(r.kind) ?? logged.set(r.kind, []).get(r.kind)!).push(r.name);
  const log = (kind: Kind) => logged.get(kind) ?? [];

  add("Drafts written or changed", log("draft_changed"));
  add("Published", names("SELECT coalesce(nullif(title, ''), 'Untitled') AS name FROM drafts WHERE owner_id = ? AND published_at >= ? AND published_at < ? ORDER BY published_at"));
  add("Shared links", storyNames(`SELECT st.title, st.title_en, st.lang FROM shares h JOIN stories st ON st.id = h.story_id
    WHERE h.owner_id = ? AND h.created_at >= ? AND h.created_at < ? ORDER BY h.created_at`));
  add("Sources added", names("SELECT name FROM sources WHERE owner_id = ? AND kind != 'agent' AND created_at >= ? AND created_at < ? ORDER BY created_at"));
  add("Rules added", names("SELECT action || ' ' || kind || ' ' || value AS name FROM rules WHERE owner_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at"));
  add("Sources removed", log("source"));
  add("Rules removed", log("rule"));
  add("Unsaved", log("saved"));
  add("Drafts deleted", log("draft"));
  add("Shares stopped", log("share"));

  // what peppermint did for the reader, last: a day nobody opened the app is still a day it worked
  const written = (lens: string) => storyNames(`SELECT st.title, st.title_en, st.lang FROM lens_cache l JOIN stories st ON st.id = l.story_id
    WHERE st.owner_id = ? AND l.lens = '${lens}' AND l.done = 1 AND l.created_at >= ? AND l.created_at < ? GROUP BY st.id ORDER BY min(l.created_at), st.id`);
  add("Articles written for you", written("article"));
  add("Briefs written for you", [], written("brief").length);
  add("Reports collected", [], within<{ n: number }>("SELECT count(*) AS n FROM items WHERE owner_id = ? AND fetched_at >= ? AND fetched_at < ?")[0].n);

  const alerts: string[] = [];
  if (log("cleared").length) alerts.push(`The reading history was cleared (${log("cleared").reduce((a, n) => a + Number(n), 0)} entries)`);
  if (log("source").length >= 10) alerts.push(`${log("source").length} sources were removed`);

  const used = db.query("SELECT ms FROM usage WHERE owner_id = ? AND day = ?").get(owner, day) as { ms: number } | null;
  return { app: "peppermint", day, minutes: used ? Math.floor(used.ms / 60_000) : null, lines, alerts };
}

/* ---------- routes ---------- */
type Handler = (c: { req: Request; url: URL; owner: number | null }) => Response | Promise<Response>;
const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "private, no-store" } });

export function activityRoutes(route: (method: string, path: string, h: Handler, open?: boolean, scope?: string) => void) {
  route("GET", "/api/activity", ({ url, owner }) => {
    const day = url.searchParams.get("day") ?? shift(slotNow().day, -1);
    return validDay(day) ? reply(activity(owner!, day)) : reply({ error: "A day looks like 2026-12-25." }, 400);
  }, false, "activity");
  route("POST", "/api/activity/time", async ({ req, owner }) => {
    let b: Record<string, unknown>; try { b = await readFields(req, 256); } catch { return reply({ error: "Request too large." }, 413); }
    addUsage(owner!, b.ms);
    return reply({ ok: true });
  });
}
