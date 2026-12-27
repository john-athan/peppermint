// The other two mails in the briefing's frame: a new piece to subscribers and a notification. Built, never sent.
process.env.PEPPERMINT_DB = ":memory:";
process.env.PEPPERMINT_LLM = "off";
import { test, expect } from "bun:test";
const { subscriberMail, chartPicture } = await import("../server/desk");
const { noticeMail } = await import("../server/notify");
import type { Block } from "../shared/types";

const HOSTILE = `<script>alert("x")</script> & Co`;
const OFF = "https://pm.example/@jo/unsubscribe/tok1";
const PIECE = { author: "Jo", title: HOSTILE, paras: ["First <b>paragraph</b>.", "Second."], url: "https://pm.example/@jo/piece", off: OFF };
const CHART: Block = { id: "c", type: "chart", text: JSON.stringify({ title: "Delayed trains", unit: "%", data: { Mon: 12, Tue: 18 } }) };

/** What every mail in the frame holds to: dark mode on inline styles, nothing a mail app strips. */
function framed(html: string) {
  expect(html).toContain("@media (prefers-color-scheme:dark)");
  for (const cls of ["bg", "card", "ink", "btn"]) expect(html).toMatch(new RegExp(`class="${cls}"[^>]*style="`));
  expect(html).not.toContain("<svg");
  expect(html).not.toContain("data:");
  expect(html).not.toContain("<script");
}

test("a new piece to a subscriber: escaped, the public photo by URL, unsubscribe in both parts", () => {
  const m = subscriberMail({ ...PIECE, photo: "https://pm.example/@jo/photo/3", chart: { png: new Uint8Array([1]), alt: "a" } });
  framed(m.html);
  expect(m.subject).toBe(HOSTILE);
  expect(m.html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; Co</h1>");
  expect(m.html).toContain("First &lt;b&gt;paragraph&lt;/b&gt;.");
  expect(m.html).toContain('src="https://pm.example/@jo/photo/3"');
  expect(m.inline).toEqual([]); // the photo wins over the chart
  expect(m.html).toContain(">Weiterlesen</a>");
  expect(m.html).toContain(`href="${OFF}"`);
  expect(m.text).toBe(`${HOSTILE}\n\nFirst <b>paragraph</b>.\n\nSecond.\n\nWeiterlesen: ${PIECE.url}\n\nAbmelden: ${OFF}`);
});

test("without a photo the first chart travels inside the message by Content-ID; without either there is no picture", async () => {
  const chart = await chartPicture([{ id: "b", type: "chart", text: "not json" }, CHART], "de");
  const m = subscriberMail({ ...PIECE, chart: chart ?? { png: new Uint8Array([1]), alt: "Delayed trains" } }); // no converter on this machine: a stand-in
  framed(m.html);
  expect(m.html).toContain('src="cid:chart@peppermint"');
  expect(m.html).toContain('alt="Delayed trains"');
  expect(m.inline.map(i => [i.cid, i.mime])).toEqual([["chart@peppermint", "image/png"]]);
  expect(await chartPicture([{ id: "b", type: "chart", text: "not json" }], "de")).toBe(null);
  const bare = subscriberMail({ ...PIECE, chart: null });
  expect(bare.html).not.toContain("<img");
  expect(bare.inline).toEqual([]);
});

test("a notification: one card with title, body and the button, escaped, no picture", () => {
  const link = "https://pm.example/studio/4?a=1&b=2";
  const m = noticeMail({ title: HOSTILE, body: "An office <answered>." }, link);
  framed(m.html);
  expect(m.subject).toBe(HOSTILE);
  expect(m.text).toBe(`An office <answered>.\n\n${link}`);
  expect(m.html).toContain("&lt;script&gt;");
  expect(m.html).toContain("An office &lt;answered&gt;.");
  expect(m.html).toContain('href="https://pm.example/studio/4?a=1&amp;b=2"');
  expect(m.html).toContain(">Open in peppermint</a>");
  expect(m.html).not.toContain("<img");
});
