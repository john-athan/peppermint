// The article's format: head lines, citations, figure blocks. What Claude writes must reach the reader as blocks the
// app draws, and anything broken must fall out quietly instead of showing as raw JSON.
import { test, expect } from "bun:test";
import { articleParts, blocks, runs } from "../client/lib/lens";
import { hours, normalizeFigure } from "../shared/figure";
import { withoutCharts } from "../shared/chart";

test("head lines: sources, pictures and kicker are read, the body starts after them", () => {
  const t = `@sources [{"n":1,"site":"Herald","title":"KITA signs","url":"https://x.test/a","kind":"feed","story":true}]\n@pictures []\n@kicker Explainer\n\nFirst paragraph [1].`;
  const a = articleParts(t);
  expect(a.sources[0].site).toBe("Herald");
  expect(a.kicker).toBe("Explainer");
  expect(a.body.trim()).toBe("First paragraph [1].");
});

test("head lines still streaming in show no body yet", () => {
  expect(articleParts(`@sources [{"n":1,"site":"Her`).body).toBe("");
  expect(articleParts(`@sources []\n@kick`).body).toBe("");
});

test("citations become runs of their own only in an article, and neighbours merge", () => {
  expect(runs("A fact [3]. Another [2][5] and [4, 6].", true)).toEqual([
    { s: "A fact" }, { s: "", c: [3] }, { s: ". Another" }, { s: "", c: [2, 5] }, { s: " and" }, { s: "", c: [4, 6] }, { s: "." },
  ]);
  expect(runs("Footnote [3] in an original.")).toEqual([{ s: "Footnote [3] in an original." }]);
  expect(runs("**Bold [1]** rest", true)).toEqual([{ s: "Bold", b: true }, { s: "", c: [1] }, { s: " rest" }]);
});

test("figure blocks are drawn, broken ones are dropped, an open one waits", () => {
  const ok = '```figure\n{"type": "units", "of": 610, "unit": "firms", "views": [{"label": "Ready", "n": 102}]}\n```';
  const bad = '```figure\n{"type": "units", "of": 610}\n```';
  const b = blocks("article", `Intro.\n\n${ok}\n\n${bad}\n\nMore.\n\n\`\`\`figure\n{"type": "ta`);
  expect(b.map(x => x.t)).toEqual(["p", "figure", "p", "chart-wait"]);
  expect(withoutCharts(`A\n\n${ok}\n\nB`)).toBe("A\n\nB");
});

test("timeline: durations in words, open spans, the axis spans at least a decade of hours", () => {
  expect(hours("72h")).toBe(72);
  expect(hours("2w")).toBe(336);
  expect(hours("1y")).toBe(8760);
  const r = normalizeFigure({ type: "timeline", axis: "duration", lanes: [{ label: "Maker", marks: [{ at: "24h", label: "24 h" }] }, { spans: [{ from: "72h", to: "1y", label: "wait", tone: "warn", size: 0.71, open: true }] }] });
  expect("figure" in r).toBe(true);
  if (!("figure" in r) || r.figure.type !== "timeline") return;
  expect(r.figure.from).toBe(24);
  expect(r.figure.to).toBe(8760);
  expect(r.figure.lanes[1].spans[0]).toMatchObject({ open: true, tone: "warn", size: 0.71 });
});

test("units: a view larger than its whole, or a whole too large, is refused", () => {
  expect("error" in normalizeFigure({ type: "units", of: 100, views: [{ n: 120 }] })).toBe(true);
  expect("error" in normalizeFigure({ type: "units", of: 5000, views: [{ n: 1 }] })).toBe(true);
  const r = normalizeFigure({ type: "units", of: 610, views: [{ label: "Polish", n: 471, of: 577 }] });
  expect("figure" in r && r.figure.type === "units" && r.figure.views[0].of).toBe(577);
});

test("every kit form parses from the shape the prompt shows", () => {
  const specs = [
    { type: "change", from: "2030", to: "2040", unit: "%", rows: [{ label: "Bottles", a: 30, b: 65 }] },
    { type: "flow", steps: [{ name: "Customer" }, { name: "Supplier" }, "Lab"], forward: ["asks", "orders"], back: ["documents", "report"] },
    { type: "scale", unit: "km²", items: [{ label: "Hubble", value: 0.28 }, { label: "Roman", value: 28 }] },
    { type: "table", columns: ["Ask", "Why"], rows: [["When does support end?", "Five years at least"]] },
    { type: "quote", text: "“Practical support is essential.”", by: "Jeong Hui-cheol" },
    { type: "photo", pic: 2, caption: "The plant" },
    { type: "note", title: "What this means", text: "Ask earlier." },
  ];
  for (const s of specs) expect(normalizeFigure(s)).toHaveProperty("figure");
  const q = normalizeFigure(specs[4]);
  expect("figure" in q && q.figure.type === "quote" && q.figure.text).toBe("Practical support is essential.");
  expect("error" in normalizeFigure({ type: "stat", value: 3 })).toBe(true);
});

test("slips in a figure are repaired: prose citations, trailing commas, a chart in a figure fence, @Kicker", () => {
  const b = blocks("article", '```figure\n{"type":"units","of":10,"views":[{"n":6},],"cite":[1][2][3]}\n```\n\n```figure\n{"type":"map","data":{"Spanien":null}}\n```');
  expect(b.map(x => x.t)).toEqual(["figure", "chart"]);
  expect(b[0].t === "figure" && b[0].figure.cite).toEqual([1, 2, 3]);
  expect(articleParts("@sources []\n@Erklärstück\n\nText").kicker).toBe("Erklärstück");
  expect(articleParts("@sources []\n@pictures []\n\nText").kicker).toBe("");
  // the writer's plan of its figures is a head line, never the kicker and never body text
  const p = articleParts("@sources []\n@kicker Analysis\n@plan timeline 1, quote 3\n\nText");
  expect([p.kicker, p.body]).toEqual(["Analysis", "Text"]);
});

test("a picture Haiku saw as a banner never leads a story; the next candidate does", async () => {
  const { db } = await import("../server/db");
  const { storyImage } = await import("../server/images");
  const { mediaKey } = await import("../server/media");
  const owner = (db.query("INSERT INTO users (name, created_at) VALUES ('look', 0) RETURNING id").get() as { id: number }).id;
  const a = "https://x.test/banner.png", b = "https://x.test/photo.jpg";
  for (const [u, look] of [[a, "banner"], [b, "photo"]]) db.query("INSERT INTO media (key, owner_id, url, mime, bytes, w, h, created_at, look) VALUES (?, ?, ?, 'image/png', x'00', 1200, 630, 0, ?)").run(mediaKey(owner, u), owner, u, look);
  const img = storyImage(owner, [a, b].map(u => ({ meta: JSON.stringify({ image: u }), kind: "rss", source_id: 1 }) as any));
  expect(img?.src).toBe(`/api/media/${mediaKey(owner, b)}`);
});

test("a share page draws the article's figures and charts at rest, and keeps none of the fences", async () => {
  const { figureHtml } = await import("../server/figuresvg");
  const { normalizeFigure } = await import("../shared/figure");
  const specs = [
    `{"type":"timeline","title":"T","axis":"year","from":2024,"to":2027,"lanes":[{"label":"EU","marks":[{"at":2024.9,"label":"Dec 2024","sub":"in force"},{"at":2026.9,"label":"Dec 2026","sub":"deadline"}],"spans":[{"from":2025,"to":2026.5,"label":"transposition"}]}]}`,
    `{"type":"units","title":"U","of":20,"unit":"firms","views":[{"label":"ready","n":7}]}`,
    `{"type":"change","title":"C","from":"2024","to":"2035","unit":"t","rows":[{"label":"Copper","a":145000,"b":710000},{"label":"Lithium","a":895,"b":4142}]}`,
    `{"type":"flow","title":"F","steps":[{"name":"Claimant"},{"name":"Court"},{"name":"Maker"}],"forward":["applies","orders"],"back":["evidence"]}`,
    `{"type":"scale","title":"S","unit":"people","items":[{"label":"waiting","value":8199},{"label":"donors","value":985}]}`,
    `{"type":"table","title":"Tb","columns":["A","B"],"rows":[["x","y"]]}`,
  ];
  for (const s of specs) {
    const r = normalizeFigure(s);
    expect("figure" in r).toBe(true);
    const html = figureHtml((r as any).figure, "en");
    expect(html.length).toBeGreaterThan(40);
    // well formed enough to parse: every svg opened is closed, no NaN reached a coordinate
    expect((html.match(/<svg/g) ?? []).length).toBe((html.match(/<\/svg>/g) ?? []).length);
    expect(html).not.toContain("NaN");
  }
});

test("citation markers a writer left inside a figure are dropped; its cite list keeps the sources", () => {
  const r = normalizeFigure(`{"type":"table","title":"Requests [1]","columns":["Likely request [1]","Angle"],"rows":[["Design files [2][3]","BOM"]],"cite":[1]}`) as any;
  expect(r.figure.title).toBe("Requests");
  expect(r.figure.columns[0]).toBe("Likely request");
  expect(r.figure.rows[0][0]).toBe("Design files");
  expect(r.figure.cite).toEqual([1]);
});
