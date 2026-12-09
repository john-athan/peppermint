// A thin day fills the edition with what Claude kept earlier this week and nobody saw, after the day's own stories,
// so the best of the week reaches Today and the morning briefing instead of waiting in the feed.
process.env.PEPPERMINT_DB = ":memory:";
process.env.PEPPERMINT_LLM = "off";
import { test, expect } from "bun:test";
const { db, now, setSetting } = await import("../server/db");
const { buildEdition, currentEditionId, editionPool } = await import("../server/palate");
const { saveJudgement } = await import("../server/judge");
const O = 951;
db.query("INSERT INTO users (id, name, created_at) VALUES (?, 'work', ?)").run(O, now());
db.query("INSERT INTO sources (id, owner_id, kind, name, created_at) VALUES (951, ?, 'feed', 'blog', ?)").run(O, now());
setSetting(O, "budget", 4);
const mk = (name: string, ageH: number) => {
  const t = now() - ageH * 3600_000;
  const id = (db.query("INSERT INTO stories (owner_id, title, keys, tags, first_at, last_at) VALUES (?, ?, '[]', '{\"topics\":[\"Law\"]}', ?, ?) RETURNING id").get(O, name, t, t) as any).id;
  db.query("INSERT INTO items (owner_id, source_id, ext_id, title, published_at, fetched_at, tagged, story_id) VALUES (?, 951, ?, ?, ?, ?, 1, ?)").run(O, name, name, t, t, id);
  return id as number;
};
const titles = (edId: number) => (db.query("SELECT st.title FROM edition_items ei JOIN stories st ON st.id = ei.story_id WHERE ei.edition_id = ? ORDER BY ei.rank").all(edId) as any[]).map(r => r.title);

test("the day's new picks come first, then unseen picks of the week fill the edition; seen and shown ones stay out", () => {
  const today = mk("today's pick", 2);
  const w1 = mk("Tuesday's best", 50), w2 = mk("Monday's second", 80), seen = mk("seen in the feed", 60), left = mk("left out", 55), old = mk("ten days old", 240);
  saveJudgement(O, [w1, w2, seen, left, old], [w1, seen, w2, old]);
  db.query("INSERT INTO signals (owner_id, story_id, kind, at) VALUES (?, ?, 'seen', ?)").run(O, seen, now());
  saveJudgement(O, editionPool(O, currentEditionId(O)).map(s => s.id), [today]);
  const ed = buildEdition(O);
  expect(titles(ed.id)).toEqual(["today's pick", "Tuesday's best", "Monday's second"]);
});

test("a full day needs no filling", () => {
  setSetting(O, "budget", 1);
  expect(titles(buildEdition(O).id)).toEqual(["today's pick"]);
});
