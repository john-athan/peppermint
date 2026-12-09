// Claude judges the day's stories: Haiku reads who the reader is and one line per candidate, and answers with the ids
// it would show, most interesting first. That order makes the edition and the feed after it (palate.ts); no topic caps
// or thresholds sit on top of it. Hard rules (never, always) and stories you already touched still hold.
import { AGENT_STORIES, db, now, setting } from "./db";
import { askJSON, hasLLM, SMALL_MODEL } from "./llm";
import { affinities, currentEditionId, editionPool, rules, scoreStories } from "./palate";
import { palateNote, readingLang } from "./lens";

const EVERY = 30 * 60_000; // a new run when new stories came in, at most this often
const MAX = 400; // stories per run; a busier day sends the palate's best 400
const KNOWN_DAYS = 30, KNOWN_MAX = 200; // what the reader already knows: shown or read in the last 30 days, newest 200
const lastRun = new Map<number, number>(), running = new Set<number>(), wide = new Set<number>();

/** The palate changed in a way the reader asked for: judge again on the next tick. `week` judges the whole last week
 *  instead of this slot, for a change that redefines what the account is for (its brief): otherwise the feed after
 *  the edition would keep showing what earlier runs kept under the old brief. */
export const rejudge = (owner: number, { week = false } = {}) => { lastRun.delete(owner); if (week) wide.add(owner); };

/** The candidates of the next run: this slot's pool, or after a brief change every story of the last week. */
export function judgePool(owner: number) {
  if (!wide.has(owner)) return editionPool(owner, currentEditionId(owner));
  return db.query(`SELECT id, title, title_en, tags, last_at, item_count, lang FROM stories st WHERE owner_id = ? AND last_at > ?
    AND EXISTS (SELECT 1 FROM items i WHERE i.story_id = st.id) AND id NOT IN (${AGENT_STORIES})`).all(owner, now() - 7 * 86400_000) as ReturnType<typeof editionPool>;
}

const SYSTEM = (edition: number, lang: "en" | "de") => `You choose the news for one reader. You get what is known about the reader, then today's stories, one per line as "id | source | headline | gist".
Return the ids of the stories this reader will find worth their time, most interesting first. Leave out the ones they would not want to see.
Order them like a good editor would for this reader: the first ${edition} make their edition, so they should not repeat the same news and should not all be about one subject.
When the reader says what they read for, that decides: a story outside it is left out even when it touches a topic they like. Returning fewer stories than ${edition} is right on a day with fewer that fit.
When several of today's stories tell the same news or explain the same rule, keep only the one that says the most.
The reader only wants news they do not have yet. "Already known" lists what they were shown or read in the last ${KNOWN_DAYS} days. Leave out a story whose news is already there, also when another outlet tells it again or explains the basics once more. Keep a story on a known subject only when it adds something the known stories do not say: a new date, scope, decision, number, or a company affected. The rule itself, its main deadline or who it applies to in general is not new once a known story said it. For each story you keep on a known subject, add an entry to "news": its id and what is new, as a short phrase in ${lang === "de" ? "German" : "English"} (for example "now also cameras, from February 2027"). Stories on subjects new to the reader get no entry.`;
const SCHEMA = { type: "object", additionalProperties: false, required: ["ids"], properties: {
  ids: { type: "array", items: { type: "integer" } },
  news: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "what"], properties: { id: { type: "integer" }, what: { type: "string" } } } },
} };

const titles = (rows: { title: string; title_en: string | null }[]) => rows.map(r => `- ${r.title_en || r.title}`).join("\n") || "- none";

/** Who the reader is: the palate's weights and rules, what they follow and had researched, what they read and waved off lately. */
export function readerProfile(owner: number) {
  const aff = [...affinities(owner).values()].filter(a => Math.abs(a.weight) >= 0.3).sort((a, b) => b.weight - a.weight);
  const w = (a: { kind: string; name: string; weight: number }) => `${a.kind} ${a.name} (${a.weight.toFixed(1)})`;
  const since = now() - 14 * 86400_000;
  const recent = (kinds: string[], n: number) => db.query(`SELECT st.title, st.title_en FROM stories st WHERE st.id IN
    (SELECT story_id FROM signals WHERE owner_id = ? AND at > ? AND kind IN (${kinds.map(() => "?").join(",")}) GROUP BY story_id ORDER BY max(at) DESC LIMIT ?)`)
    .all(owner, since, ...kinds, n) as { title: string; title_en: string | null }[];
  const follows = db.query(`SELECT st.title, st.title_en FROM follows f JOIN stories st ON st.id = f.story_id WHERE f.owner_id = ? ORDER BY f.at DESC LIMIT 15`).all(owner) as any[];
  const research = (db.query(`SELECT input FROM tasks WHERE owner_id = ? AND kind = 'dossier' AND status != 'dismissed' ORDER BY updated_at DESC LIMIT 10`).all(owner) as { input: string }[])
    .map(t => `- ${t.input.replace(/^Research:\s*/i, "").slice(0, 160)}`).join("\n") || "- none";
  return [
    palateNote(owner),
    `Reads: ${setting<string[]>(owner, "langs", ["en", "de"]).join(", ")}.`,
    `Weights from what the reader did and said (-3 to 3):\nLikes: ${aff.filter(a => a.weight > 0).slice(0, 30).map(w).join(", ") || "none yet"}\nDislikes: ${aff.filter(a => a.weight < 0).reverse().slice(0, 15).map(w).join(", ") || "none yet"}`,
    `Rules the reader set: ${rules(owner).map(r => `${r.action} ${r.kind} "${r.value}"`).join("; ") || "none"}`,
    `Stories the reader follows:\n${titles(follows)}`,
    `Questions the reader had researched:\n${research}`,
    `Read lately:\n${titles(recent(["open", "read", "more", "pin", "rescue", "dwell"], 30))}`,
    `Waved off lately:\n${titles(recent(["less", "hide"], 15))}`,
    `Already known (shown or read in the last ${KNOWN_DAYS} days, newest first):\n${known(owner)}`,
  ].join("\n\n");
}

/** What the reader already has: every story an earlier edition showed or they opened in the last 30 days, headline and
 *  gist, newest first. The judge leaves out what retells it and says what a kept story adds to it. */
function known(owner: number) {
  const since = now() - KNOWN_DAYS * 86400_000;
  const rows = db.query(`SELECT st.title, st.title_en,
      (SELECT coalesce(json_extract(i.tags, '$.summary_en'), i.summary) FROM items i WHERE i.story_id = st.id ORDER BY i.published_at LIMIT 1) AS gist
    FROM stories st WHERE st.owner_id = ? AND st.id IN (
      SELECT ei.story_id FROM edition_items ei JOIN editions e ON e.id = ei.edition_id WHERE e.owner_id = ? AND e.created_at > ? AND e.id != ?
      UNION SELECT story_id FROM signals WHERE owner_id = ? AND at > ? AND story_id IS NOT NULL AND kind IN ('open', 'read', 'more', 'pin', 'dwell', 'lens'))
    ORDER BY st.last_at DESC LIMIT ?`).all(owner, owner, since, currentEditionId(owner), owner, since, KNOWN_MAX) as { title: string; title_en: string | null; gist: string | null }[];
  const flat = (v: string | null, n: number) => (v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  return rows.map(r => `- ${flat(r.title_en || r.title, 140)}${r.gist ? ` | ${flat(r.gist, 110)}` : ""}`).join("\n") || "- nothing yet";
}

/** What Claude said a kept story adds to a subject the reader already knows, or null. */
export const newsOf = (owner: number, story: number) =>
  (db.query("SELECT news FROM judged WHERE owner_id = ? AND story_id = ? AND rank IS NOT NULL").get(owner, story) as { news: string | null } | null)?.news ?? null;

/** One line per story, newest first (not in the palate's order, which Claude would copy): its id, sources, English
 *  headline and the gist of its first report. */
function storyLines(ids: number[]) {
  const rows = db.query(`SELECT st.id, st.title, st.title_en,
      (SELECT group_concat(DISTINCT s.name) FROM items i JOIN sources s ON s.id = i.source_id WHERE i.story_id = st.id) AS sources,
      (SELECT coalesce(json_extract(i.tags, '$.summary_en'), i.summary) FROM items i WHERE i.story_id = st.id ORDER BY i.published_at LIMIT 1) AS gist
    FROM stories st WHERE st.id IN (${ids.map(() => "?").join(",")}) ORDER BY st.last_at DESC`).all(...ids) as { id: number; title: string; title_en: string | null; sources: string; gist: string | null }[];
  const flat = (s: string | null, n: number) => (s ?? "").replace(/\s+/g, " ").replace(/\|/g, "/").trim().slice(0, n);
  return rows.map(r => `${r.id} | ${flat(r.sources, 60)} | ${flat(r.title_en || r.title, 160)} | ${flat(r.gist, 220)}`).join("\n");
}

/** Stores one run: the ids Claude returned, in its order, out of the stories it was given; the rest it left out. */
export function saveJudgement(owner: number, given: number[], ids: unknown[], news: unknown = []) {
  const pool = new Set(given), seen = new Set<number>();
  const kept = ids.map(Number).filter(id => Number.isInteger(id) && pool.has(id) && !seen.has(id) && !!seen.add(id));
  if (!kept.length) return 0; // an answer with no usable id says nothing; it must not leave every story out
  const rank = new Map(kept.map((id, i) => [id, i + 1])), at = now();
  // what a kept story adds to a subject the reader knows: one short phrase, only for a story Claude kept
  const what = new Map((Array.isArray(news) ? news : []).flatMap((n: any) => {
    const id = Number(n?.id), w = typeof n?.what === "string" ? n.what.replace(/\s+/g, " ").trim().slice(0, 160) : "";
    return rank.has(id) && w ? [[id, w] as const] : [];
  }));
  const up = db.query(`INSERT INTO judged (owner_id, story_id, rank, of, at, news) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(owner_id, story_id) DO UPDATE SET rank = excluded.rank, of = excluded.of, at = excluded.at, news = excluded.news`);
  db.transaction(() => { for (const id of given) up.run(owner, id, rank.get(id) ?? null, kept.length, at, what.get(id) ?? null); })();
  return kept.length;
}

/** Due when Claude has not judged since the server started (or the palate changed), or when new stories came in and the last run is half an hour old. */
export function judgeDue(owner: number) {
  if (!hasLLM() || running.has(owner)) return false;
  const last = lastRun.get(owner);
  if (last === undefined) return true;
  if (now() - last < EVERY) return false;
  const pool = editionPool(owner, currentEditionId(owner)).map(s => s.id);
  return pool.length > 0 && !!db.query(`SELECT 1 FROM (SELECT value AS id FROM json_each(?)) p WHERE p.id NOT IN (SELECT story_id FROM judged WHERE owner_id = ?)`).get(JSON.stringify(pool), owner);
}

/** One run over this slot's candidates. Returns true when it stored a new order; a failed run is tried again after EVERY. */
export async function judge(owner: number): Promise<boolean> {
  running.add(owner); lastRun.set(owner, now());
  try {
    const week = wide.has(owner);
    const pool = scoreStories(owner, judgePool(owner)).filter(s => s.verdict !== "never")
      .sort((a, b) => b.score - a.score).slice(0, MAX).map(s => s.story_id);
    if (!pool.length) return false;
    const user = `<reader>\n${readerProfile(owner)}\n</reader>\n\n<stories>\n${storyLines(pool)}\n</stories>`;
    const out = await askJSON<{ ids: unknown[]; news?: unknown }>(SYSTEM(setting<number>(owner, "budget", 12), readingLang(owner)), user, SCHEMA, { model: SMALL_MODEL, background: true });
    if (!Array.isArray(out?.ids) || !out.ids.length) return false;
    const n = saveJudgement(owner, pool, out.ids, out.news);
    console.log(`judge: Claude kept ${n} of ${pool.length} stories${week ? " of the last week" : ""}`);
    if (n > 0 && week) wide.delete(owner);
    return n > 0;
  } catch (e) { console.error("judge", e); return false; } finally { running.delete(owner); }
}
