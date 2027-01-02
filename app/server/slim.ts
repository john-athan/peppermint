// The older daily copies keep every row but not the bytes of pictures, which would otherwise be most of the disk they
// take. The two newest stay complete. Runs as `peppermint slim <dir>` in a process of its own (db.ts starts it),
// because rewriting a copy with SQLite takes seconds and would hold up every request of the server.
import { Database } from "bun:sqlite";
import { readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

const COPY = /^peppermint-\d{4}-\d{2}-\d{2}\.db$/;
export const copies = (dir: string) => readdirSync(dir).filter(f => COPY.test(f)).sort();
export function sweep(dir: string) {
  for (const f of readdirSync(dir)) if (f.endsWith(".tmp") && COPY.test(f.slice(0, -4))) rmSync(join(dir, f), { force: true });
}

// media_variants is made again from media on demand, media.bytes is fetched again from its url; photos are uploads
// that only the complete copies still hold
const NO_ROWS = "media_variants";
const EMPTIED: Record<string, string> = { "media.bytes": "NULL", "photos.bytes": "X''", "photos.public_bytes": "NULL" };

// asked of the content and not of a marker: a marker would travel with a copy that is put back as the live database
export function hasBytes(path: string): boolean {
  const db = new Database(path, { readonly: true });
  try {
    return !!(db.query(`SELECT EXISTS (SELECT 1 FROM media WHERE bytes IS NOT NULL) OR EXISTS (SELECT 1 FROM ${NO_ROWS})
      OR EXISTS (SELECT 1 FROM photos WHERE length(bytes) > 0 OR public_bytes IS NOT NULL) AS yes`).get() as { yes: number }).yes;
  } finally { db.close(); }
}

// built as a new database instead of emptying a second full copy and vacuuming it: that needs more free disk than one
// copy, this needs the size of the slim one and never reads the bytes it leaves out
function slim(path: string) {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  const db = new Database(tmp, { create: true });
  try {
    db.exec("PRAGMA journal_mode = OFF");
    db.query("ATTACH ? AS old").run(path);
    db.transaction(() => {
      const tables = db.query("SELECT name, type, wr FROM pragma_table_list WHERE schema = 'old' AND type != 'view' AND name NOT GLOB 'sqlite_*'").all() as { name: string; type: string; wr: number }[];
      const schema = db.query("SELECT name, type, sql FROM old.sqlite_schema WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*'").all() as { name: string; type: string; sql: string }[];
      // a virtual table makes its shadow tables itself, and the search index is filled through it again: SQLite may
      // refuse writes to shadow tables
      const shadow = new Set(tables.filter(t => t.type === "shadow").map(t => t.name));
      for (const s of schema) if (s.type === "table" && !shadow.has(s.name)) db.exec(s.sql);
      for (const t of tables) {
        if (t.type === "shadow") continue;
        if (t.name === NO_ROWS) continue;
        const cols = (db.query("SELECT name FROM pragma_table_info(?, 'old')").all(t.name) as { name: string }[]).map(c => c.name);
        if (!t.wr) cols.unshift("rowid");
        const into = cols.map(c => `"${c}"`).join(", ");
        const from = cols.map(c => EMPTIED[`${t.name}.${c}`] ?? `"${c}"`).join(", ");
        db.exec(`INSERT INTO main."${t.name}" (${into}) SELECT ${from} FROM old."${t.name}"`);
      }
      // last, so no trigger fires on the copied rows
      for (const s of schema) if (s.type !== "table") db.exec(s.sql);
    })();
    const check = db.query("PRAGMA main.quick_check").all() as { quick_check: string }[];
    if (check[0]?.quick_check !== "ok") throw new Error(`quick_check: ${check[0]?.quick_check}`);
    db.close();
    renameSync(tmp, path);
  } catch (e) {
    db.close();
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Slims every copy but the `complete` newest, one after another. A copy that fails stays as it is. Returns how many failed. */
export function slimOld(dir: string, complete = 2): number {
  sweep(dir);
  let failed = 0;
  for (const f of copies(dir).slice(0, -complete)) {
    try {
      if (!hasBytes(join(dir, f))) continue;
      const t = performance.now();
      slim(join(dir, f));
      console.log(`backup slimmed: ${f} (${((performance.now() - t) / 1000).toFixed(1)} s)`);
    } catch (e) { failed++; console.error(`backup not slimmed: ${f}:`, (e as Error).message); }
  }
  return failed;
}
