// The daily copies: the two newest complete, older ones without picture bytes and otherwise whole (server/slim.ts).
import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "peppermint-backup-")), backups = join(dir, "backups");
const before = process.env.PEPPERMINT_DB;
process.env.PEPPERMINT_DB = join(dir, "live.db");
const mod = await import("../server/db");
const { backupIfDue, db } = mod;
const { hasBytes, slimOld } = await import("../server/slim");
process.env.PEPPERMINT_DB = before;
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const blob = new Uint8Array(20_000).fill(7);
db.exec(`INSERT INTO users (id, name, created_at) VALUES (1, 'ada', 1);
  INSERT INTO sources (id, owner_id, kind, name, created_at) VALUES (1, 1, 'rss', 'Feed', 1);
  INSERT INTO items (id, owner_id, source_id, ext_id, title, published_at, fetched_at) VALUES (7, 1, 1, 'a', 'Flohmarkt am Hafen', 1, 1);
  INSERT INTO settings (owner_id, key, value) VALUES (1, 'brief', '"x"');
  INSERT INTO judged (owner_id, story_id, of, at) SELECT 1, 1, 1, 1 WHERE 0;`);
for (let i = 0; i < 30; i++) db.query("INSERT INTO media (key, owner_id, url, mime, bytes, w, h, created_at) VALUES (?, 1, 'https://example.org/p.jpg', 'image/jpeg', ?, 10, 10, 1)").run(`k${i}`, blob);
db.query("INSERT INTO media_variants (key, w, mime, bytes) VALUES ('k0', 160, 'image/webp', ?)").run(blob);
db.query("INSERT INTO photos (id, owner_id, mime, bytes, public_bytes, w, h, created_at) VALUES (1, 1, 'image/jpeg', ?, ?, 10, 10, 1)").run(blob, blob);

const day = (n: number) => `peppermint-2026-01-${String(n).padStart(2, "0")}.db`;
const full = join(dir, "full.db");
db.query("VACUUM INTO ?").run(full);
const put = (...days: number[]) => { for (const n of days) { copyFileSync(full, join(backups, day(n))); utimesSync(join(backups, day(n)), 1e9, 1e9); } };

function counts(path: string) {
  const c = new Database(path, { readonly: true });
  const tables = c.query("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type != 'view' AND name NOT GLOB 'sqlite_*' ORDER BY name").all() as { name: string }[];
  const out = Object.fromEntries(tables.map(t => [t.name, (c.query(`SELECT count(*) AS n FROM "${t.name}"`).get() as { n: number }).n]));
  c.close();
  return out;
}
const schema = (path: string) => { const c = new Database(path, { readonly: true }); const s = c.query("SELECT type, name, sql FROM sqlite_schema ORDER BY name").all(); c.close(); return s; };

test("the daily run keeps 7, the two newest complete, the older ones without picture bytes", async () => {
  expect(backupIfDue(backups)).toBeTruthy();
  await mod.slimming;
  rmSync(join(backups, readdirSync(backups)[0]));
  put(1, 2, 3, 4, 5, 6, 7);
  utimesSync(join(backups, day(7)), 1e9, 1e9);
  writeFileSync(join(backups, `${day(3)}.tmp`), "half");
  const today = backupIfDue(backups)!;
  await mod.slimming;

  const names = readdirSync(backups).sort();
  expect(names).toEqual([day(2), day(3), day(4), day(5), day(6), day(7), today.split("/").pop()!]);
  expect([today, join(backups, day(7))].map(hasBytes)).toEqual([true, true]);
  const whole = counts(today);
  for (const n of [2, 3, 4, 5, 6]) {
    const path = join(backups, day(n));
    expect(hasBytes(path)).toBe(false);
    expect(counts(path)).toEqual({ ...whole, media_variants: 0 });
    expect(schema(path)).toEqual(schema(today));
    expect(statSync(path).size).toBeLessThan(statSync(today).size - 500_000);
  }
  const c = new Database(join(backups, day(2)), { readonly: true });
  expect(c.query("SELECT count(*) AS n, count(bytes) AS b, count(url) AS u FROM media").get()).toEqual({ n: 30, b: 0, u: 30 });
  expect(c.query("SELECT length(bytes) AS b, public_bytes, w FROM photos").get()).toEqual({ b: 0, public_bytes: null, w: 10 });
  expect(c.query("SELECT rowid FROM search WHERE search MATCH 'flohmarkt'").all()).toEqual([{ rowid: 7 }]);
  expect(c.query("SELECT rowid FROM search_tri WHERE search_tri MATCH 'markt'").all()).toEqual([{ rowid: 7 }]);
  c.close();

  // a slim copy is left as it is
  const was = statSync(join(backups, day(2))).ino;
  expect(slimOld(backups)).toBe(0);
  expect(statSync(join(backups, day(2))).ino).toBe(was);
});

test("a copy that cannot be slimmed stays as it was and does not hold up the others", () => {
  rmSync(backups, { recursive: true });
  mkdirSync(backups);
  put(1, 2, 3, 4);
  // fails half way through the copy: a row the table's own CHECK refuses
  const bad = new Database(join(backups, day(1)));
  bad.exec("PRAGMA ignore_check_constraints = ON; INSERT INTO rules (owner_id, action, kind, value, created_at) VALUES (1, 'nonsense', 'topic', 'x', 1)");
  bad.close();
  const bytes = readFileSync(join(backups, day(1)));
  expect(slimOld(backups)).toBe(1);
  expect(readFileSync(join(backups, day(1))).equals(bytes)).toBe(true);
  expect(hasBytes(join(backups, day(2)))).toBe(false);
  expect(readdirSync(backups).filter(f => f.endsWith(".tmp"))).toEqual([]);
});

test("a slim copy put in place as the live database starts like any other", async () => {
  const restored = join(dir, "restored.db");
  copyFileSync(join(backups, day(2)), restored);
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "../server/main.ts"), "members"], { env: { ...process.env, PEPPERMINT_DB: restored, PEPPERMINT_NO_SCHEDULER: "1" }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  expect(err).toBe("");
  expect(code).toBe(0);
  expect(out).toContain("ada");
  expect(existsSync(restored)).toBe(true);
});
