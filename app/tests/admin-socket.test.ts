// The admin socket: the same API as the app, for whoever can open a file only root and peppermint's user may open.
// It is how Claude works on an account from ssh without a passkey (docs/backend.md "Admin socket").
import { tmpdir } from "node:os";
import { join } from "node:path";
import { statSync } from "node:fs";
const SOCK = join(tmpdir(), `peppermint-admin-${process.pid}.sock`);
process.env.PEPPERMINT_DB = ":memory:";
process.env.PEPPERMINT_NO_SCHEDULER = "1";
process.env.PORT = "0";
process.env.PEPPERMINT_ORIGIN = "http://localhost:4317";
process.env.PEPPERMINT_LLM = "off";
process.env.PEPPERMINT_ADMIN_SOCKET = SOCK;
import { expect, test } from "bun:test";
const { server, admin } = await import("../server/main");
const { db, now } = await import("../server/db");
db.query("INSERT INTO users (id, name, created_at) VALUES (1, 'John', ?), (2, 'Pareo', ?)").run(now(), now());
const call = (path: string, init: RequestInit = {}) => fetch(`http://admin${path}`, { ...init, unix: SOCK } as any);

test("the socket is open to its owner only", () => {
  expect(admin).not.toBeNull();
  expect(statSync(SOCK).mode & 0o777).toBe(0o600);
});

test("an account is named by id or name, and its routes run as that reader", async () => {
  expect((await (await call("/accounts")).json()).accounts.map((a: any) => a.name)).toEqual(["John", "Pareo"]);
  expect((await call("/api/palate")).status).toBe(400);
  expect((await call("/api/palate", { headers: { "x-peppermint-owner": "nobody" } })).status).toBe(400);
  const add = await call("/api/rules", { method: "POST", headers: { "x-peppermint-owner": "pareo", "content-type": "application/json" }, body: JSON.stringify({ action: "mute", kind: "topic", value: "Climate" }) });
  expect(add.status).toBe(200);
  expect(db.query("SELECT owner_id, value FROM rules").all()).toEqual([{ owner_id: 2, value: "Climate" }]);
  const p = await (await call("/api/palate", { headers: { "x-peppermint-owner": "2" } })).json();
  expect(p.rules.map((r: any) => r.value)).toEqual(["Climate"]);
});

test("the same request over the network still needs a session", async () => {
  const r = await fetch(`http://localhost:${server.port}/api/palate`, { headers: { "x-peppermint-owner": "1" } });
  expect(r.status).toBe(401);
});
