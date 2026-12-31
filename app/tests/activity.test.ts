// The activity feed: what a day held, where a day begins, who may ask, and what clearing leaves.
process.env.PEPPERMINT_DB = ":memory:";
process.env.PEPPERMINT_NO_SCHEDULER = "1";
process.env.PORT = "0";
process.env.PEPPERMINT_ORIGIN = "http://localhost:4317";
process.env.PEPPERMINT_LLM = "off";
import { afterAll, expect, test } from "bun:test";
const { server, routes } = await import("../server/main");
const { db } = await import("../server/db");
const { accounts, createSession, COOKIE } = await import("../server/auth");
const { activity, addUsage, dayRange } = await import("../server/activity");
const { slotNow } = await import("../server/palate");
const { advance, meter, IDLE_MS } = await import("../client/lib/usage");
const BASE = `http://localhost:${server.port}`, ORIGIN = "http://localhost:4317";
afterAll(() => server.stop(true));

const DAY = "2026-12-25", noon = Date.parse("2026-12-25T11:00:00Z");
const today = () => slotNow().day;
const user = (id: number, name: string) => db.query("INSERT INTO users (id, name, role, created_at) VALUES (?, ?, 'member', 1)").run(id, name);
const story = (owner: number, id: number, title: string, lang = "en", titleEn: string | null = null) =>
  db.query("INSERT INTO stories (id, owner_id, title, title_en, tags, first_at, last_at) VALUES (?, ?, ?, ?, ?, 1, 1)").run(id, owner, title, titleEn, JSON.stringify({ lang }));
const signal = (owner: number, id: number, kind: string, at = noon, meta = {}) =>
  db.query("INSERT INTO signals (owner_id, story_id, kind, meta, at) VALUES (?, ?, ?, ?, ?)").run(owner, id, kind, JSON.stringify(meta), at);
const line = (owner: number, text: string, day = DAY) => activity(owner, day).lines.find(l => l.text === text);
const session = async (owner: number) => ({ cookie: `${COOKIE}=${await createSession(owner)}`, origin: ORIGIN, "content-type": "application/json" });
/** A device token from the command line, as `peppermint connect` hands it out. */
const connect = async (kind: string, name: string) => ({ authorization: `Bearer ${(await accounts.cli(["connect", kind, "--account", name]))!.trim().split(/\s+/).pop()}` });

test("a seeded day: lines in order, each story once, titles short and in English", () => {
  user(1, "One"); user(2, "Two");
  story(1, 11, "Langer Titel", "de", "A   long\n title " + "x".repeat(100));
  story(1, 12, "Second"); story(1, 13, "Opened only"); story(1, 14, "Passed by"); story(1, 15, "Waved off"); story(1, 16, "Duel");
  signal(1, 11, "open"); signal(1, 11, "dwell", noon, { ms: 200_000 }); signal(1, 11, "dwell", noon, { ms: 70_000 });
  signal(1, 12, "read"); signal(1, 12, "more"); signal(1, 12, "pin");
  signal(1, 13, "seen"); signal(1, 13, "open"); signal(1, 13, "dwell", noon, { ms: 10_000 });
  signal(1, 14, "seen");
  signal(1, 15, "more"); signal(1, 15, "hide");
  signal(1, 16, "duel_win");
  db.query("INSERT INTO asks (owner_id, story_id, q, lang, created_at) VALUES (1, 12, 'Why now?', 'en', ?)").run(noon);
  db.query("INSERT INTO digs (owner_id, story_id, kind, sentence, lang, answer, model, created_at) VALUES (1, 12, 'true', 'It rained.', 'en', 'a', 'm', ?)").run(noon + 1);
  db.query("INSERT INTO sources (owner_id, kind, name, created_at) VALUES (1, 'feed', 'Example News', ?), (1, 'agent', 'hidden', ?)").run(noon, noon);
  db.query("INSERT INTO rules (owner_id, action, kind, value, created_at) VALUES (1, 'mute', 'topic', 'Sport', ?)").run(noon);

  const f = activity(1, DAY);
  expect({ app: f.app, day: f.day, minutes: f.minutes, alerts: f.alerts }).toEqual({ app: "peppermint", day: DAY, minutes: null, alerts: [] });
  expect(f.lines.map(l => [l.text, l.n])).toEqual([["Stories read", 2], ["Stories opened, not read", 1], ["Stories seen in passing", 1], ["Liked", 1], ["Disliked or hidden", 1], ["Saved", 1], ["Questions asked", 2], ["Sources added", 1], ["Rules added", 1]]);
  const [first, second] = line(1, "Stories read")!.items;
  expect(first).toStartWith("A long title xxx");
  expect(first).toEndWith("… (4 min)");
  expect([...first].length).toBe(90);
  expect(second).toBe("Second");
  expect(line(1, "Stories seen in passing")!.items).toEqual([]);
  expect(line(1, "Questions asked")!.items).toEqual(["Why now?", "Is it true: It rained."]);
  expect(line(1, "Rules added")!.items).toEqual(["mute topic Sport"]);
  // another reader's day is their own
  expect(activity(2, DAY).lines).toEqual([]);
});

test("a day the app stayed closed still tells what peppermint made", () => {
  user(20, "Away"); user(21, "Other");
  story(20, 201, "Erster", "de", "First"); story(20, 202, "Second"); story(21, 211, "Not mine");
  db.query("UPDATE stories SET lang = 'de' WHERE id = 201").run(); // the pipeline fills the column as well as the tags
  const lens = (id: number, kind: string, lang: string, at: number, done = 1) =>
    db.query("INSERT INTO lens_cache (story_id, lens, lang, level, text, done, created_at) VALUES (?, ?, ?, 2, 'x', ?, ?)").run(id, kind, lang, done, at);
  lens(201, "article", "de", noon); lens(201, "article", "en", noon + 1); // one story in two languages is one article
  lens(202, "article", "de", noon + 2, 0); lens(202, "article", "en", noon - 24 * 3600_000); // unfinished, and the day before
  lens(201, "brief", "de", noon); lens(202, "brief", "de", noon); lens(211, "article", "de", noon);
  const src = db.query("INSERT INTO sources (owner_id, kind, name, created_at) VALUES (20, 'feed', 'Example News', 1) RETURNING id").get() as { id: number };
  for (let i = 0; i < 3; i++) db.query("INSERT INTO items (owner_id, source_id, ext_id, title, published_at, fetched_at) VALUES (20, ?, ?, 'T', 1, ?)").run(src.id, String(i), i ? noon : 1);
  expect(activity(20, DAY).lines).toEqual([
    { text: "Articles written for you", n: 1, items: ["First"] },
    { text: "Briefs written for you", n: 2, items: [] },
    { text: "Reports collected", n: 2, items: [] },
  ]);
});

test("a day runs from midnight to midnight in Berlin, over both clock changes", () => {
  const hours = (d: string) => { const [a, b] = dayRange(d); return (b - a) / 3600_000; };
  expect(dayRange("2026-12-25")[0]).toBe(Date.parse("2026-12-24T23:00:00Z"));
  expect(dayRange("2026-07-01")[0]).toBe(Date.parse("2026-06-30T22:00:00Z"));
  expect([hours("2026-03-29"), hours("2026-10-25"), hours("2026-12-25")]).toEqual([23, 25, 24]);
  user(3, "Night");
  story(3, 31, "Before"); story(3, 32, "After");
  signal(3, 31, "read", Date.parse("2026-12-24T22:59:59Z"));
  signal(3, 32, "read", Date.parse("2026-12-24T23:00:00Z"));
  expect(line(3, "Stories read", "2026-12-24")!.items).toEqual(["Before"]);
  expect(line(3, "Stories read")!.items).toEqual(["After"]);
});

test("removals leave a trace, ten removed sources raise an alert", async () => {
  user(4, "Remover");
  const h = await session(4);
  const del = (path: string) => fetch(BASE + path, { method: "DELETE", headers: h });
  const post = (path: string, body: unknown, method = "POST") => fetch(BASE + path, { method, headers: h, body: JSON.stringify(body) });
  story(4, 41, "Kept for later"); story(4, 42, "Also shared");
  await post("/api/signals", { kind: "pin", story_id: 41 });
  await post("/api/signals", { kind: "unpin", story_id: 41 });
  await post("/api/stories/42/share", {});
  await del("/api/stories/42/share");
  await del("/api/stories/42/share");
  await post("/api/rules", { action: "never", kind: "word", value: "gossip" });
  await del(`/api/rules/${(db.query("SELECT id FROM rules WHERE owner_id = 4").get() as { id: number }).id}`);
  const draft = await (await post("/api/drafts", {})).json() as { id: number };
  await post(`/api/drafts/${draft.id}`, { blocks: [{ id: "a", type: "h", text: "My piece" }] }, "PUT");
  await post(`/api/drafts/${draft.id}`, { blocks: [{ id: "a", type: "h", text: "My piece, again" }] }, "PUT");
  await del(`/api/drafts/${draft.id}`);
  for (let i = 0; i < 10; i++) {
    const r = db.query("INSERT INTO sources (owner_id, kind, name, created_at) VALUES (4, 'feed', ?, 1) RETURNING id").get(`Feed ${i}`) as { id: number };
    await del(`/api/sources/${r.id}`);
    if (i === 8) expect(activity(4, today()).alerts).toEqual([]);
  }
  expect(line(4, "Unsaved", today())!.items).toEqual(["Kept for later"]);
  expect(line(4, "Shares stopped", today())).toEqual({ text: "Shares stopped", n: 1, items: ["Also shared"] });
  expect(line(4, "Rules removed", today())!.items).toEqual(["never word gossip"]);
  expect(line(4, "Drafts written or changed", today())).toEqual({ text: "Drafts written or changed", n: 1, items: ["My piece, again"] });
  expect(line(4, "Drafts deleted", today())!.items).toEqual(["My piece, again"]);
  expect(line(4, "Sources removed", today())!.n).toBe(10);
  expect(line(4, "Sources removed", today())!.items.length).toBe(5);
  expect(activity(4, today()).alerts).toEqual(["10 sources were removed"]);
});

test("time in the app: browser reports add up, one is capped, nonsense is ignored", async () => {
  user(5, "Timer");
  const h = await session(5);
  const report = (ms: unknown) => fetch(BASE + "/api/activity/time", { method: "POST", headers: h, body: JSON.stringify({ ms }) });
  for (const ms of ["60000", -5, null, {}, 0]) expect((await report(ms)).status).toBe(200);
  expect(activity(5, today()).minutes).toBeNull();
  await report(90_000); await report(40_000);
  expect(activity(5, today()).minutes).toBe(2);
  await report(86_400_000);
  expect(activity(5, today()).minutes).toBe(7);
  addUsage(5, NaN);
  expect((db.query("SELECT ms FROM usage WHERE owner_id = 5").get() as { ms: number }).ms).toBe(430_000);
});

test("clearing the history takes the time and the log, and says that it happened", async () => {
  user(6, "Wiper");
  const h = await session(6);
  story(6, 61, "Gone soon");
  signal(6, 61, "read", Date.now()); signal(6, 61, "pin", Date.now());
  addUsage(6, 120_000);
  db.query("INSERT INTO activity_log (owner_id, kind, name, at) VALUES (6, 'rule', 'mute topic X', ?)").run(Date.now());
  const exported = await (await fetch(BASE + "/api/history/export", { headers: h })).json() as any;
  expect(exported.usage).toEqual([{ day: today(), ms: 120_000 }]);
  expect(exported.log.map((l: any) => l.kind)).toEqual(["rule"]);

  expect(await (await fetch(BASE + "/api/history", { method: "DELETE", headers: h })).json()).toEqual({ deleted: 2 });
  expect(activity(6, today())).toEqual({ app: "peppermint", day: today(), minutes: null, lines: [], alerts: ["The reading history was cleared (2 entries)"] });
  // clearing again neither repeats nor removes the note
  await fetch(BASE + "/api/history", { method: "DELETE", headers: h });
  expect(activity(6, today()).alerts).toEqual(["The reading history was cleared (2 entries)"]);
});

test("who may ask: the reader and an activity token, which reaches nothing else", async () => {
  const get = (path: string, headers: Record<string, string> = {}) => fetch(BASE + path, { headers });
  const mine = await get(`/api/activity?day=${DAY}`, await session(1));
  expect(mine.status).toBe(200);
  expect(mine.headers.get("cache-control")).toBe("private, no-store");
  const token = await connect("activity", "One");
  expect(await (await get(`/api/activity?day=${DAY}`, token)).json()).toEqual(await mine.json());
  expect(((await (await get("/api/activity", token)).json()) as any).day).toBe(new Date(Date.parse(today()) - 86400_000).toISOString().slice(0, 10));
  for (const bad of ["", "today", "2026-02-30", "2026-1-5"]) expect((await get(`/api/activity?day=${bad}`, token)).status).toBe(400);
  expect((await get("/api/activity")).status).toBe(401);

  expect(routes.filter(r => r.scope === "activity").map(r => `${r.method} ${r.path}`)).toEqual(["GET /api/activity"]);
  const leaked: string[] = [];
  const others = [...routes.filter(r => r.scope !== "activity").map(r => [r.method, r.path.replace(/:(\w+)/g, "1")]),
    ...["account", "members", "devices", "passkeys", "sessions"].map(p => ["GET", `/api/${p}`]), ["POST", "/api/devices/pair"]];
  for (const [method, path] of others) {
    const res = await fetch(BASE + path, { method, headers: { ...token, origin: ORIGIN, "content-type": "application/json" }, body: method === "GET" ? undefined : "{}" });
    if (![401, 403].includes(res.status)) leaked.push(`${method} ${path} -> ${res.status}`);
  }
  expect(leaked).toEqual([]);
  for (const kind of ["android", "babelfisch"]) expect([401, 403]).toContain((await get("/api/activity", await connect(kind, "One"))).status);
});

test("the meter counts while visible and touched or sounding", () => {
  let m = meter(0, true), now = 0;
  const run = (ms: number, seen: { visible?: boolean; playing?: boolean; input?: boolean } = {}) => {
    const at = { visible: seen.visible ?? m.visible, playing: seen.playing ?? m.playing };
    m = advance(m, now, { ...at, input: seen.input });
    for (let t = 0; t < ms; t += 10_000) m = advance(m, now += 10_000, at);
  };
  run(30_000);                                    // open, but nobody touched it
  expect(m.ms).toBe(0);
  run(10 * 60_000, { input: true });              // touched once: two minutes, then idle
  expect(m.ms).toBe(IDLE_MS);
  run(5 * 60_000, { playing: true });             // listening counts without a touch
  expect(m.ms).toBe(IDLE_MS + 5 * 60_000);
  run(5 * 60_000, { visible: false });            // hidden never counts
  expect(m.ms).toBe(IDLE_MS + 5 * 60_000);
  // a machine that slept counts one step, not the night
  expect(advance({ at: 0, input: 0, visible: true, playing: true, ms: 0 }, 8 * 3600_000, { visible: true, playing: true }).ms).toBe(60_000);
});
