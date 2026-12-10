<script lang="ts">
  // One figure of an article (shared/figure.ts has the format): designed once here, filled in by Claude. Each form
  // animates once when it scrolls into view, and only where the motion carries the idea: a playhead sweeps a timeline
  // so hours and years are felt, a document travels a flow and comes back, a value slides from before to after, areas
  // grow to scale, dots ripple to a new answer. Reduced motion, or no script, shows the end state.
  import { DURATION_TICKS, type Figure, type Tone } from "../../shared/figure";
  import type { ArticlePicture } from "../lib/lens";
  import Pic from "./Pic.svelte";

  let { figure, lang = "en", pictures = [], oncite }: { figure: Figure; lang?: string; pictures?: ArticlePicture[]; oncite?: (n: number) => void } = $props();

  const uid = Math.random().toString(36).slice(2, 8);
  let W = $state(0), el: HTMLElement | undefined = $state();
  const reduced = typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  // k runs 0 to 1 once the figure is in view; drawing reads it
  let k = $state(reduced ? 1 : 0), shown = $state(reduced);
  const DUR: Partial<Record<Figure["type"], number>> = { timeline: 2800, flow: 3600, change: 1200, scale: 1500 };
  let raf = 0;
  function play() {
    shown = true;
    const ms = DUR[figure.type];
    if (!ms || reduced) { k = 1; return; }
    cancelAnimationFrame(raf);
    const t0 = performance.now();
    const step = (t: number) => { k = Math.min(1, (t - t0) / ms); if (k < 1) raf = requestAnimationFrame(step); };
    k = 0; raf = requestAnimationFrame(step);
  }
  $effect(() => {
    if (!el || reduced) return;
    const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) { io.disconnect(); setTimeout(play, 150); } }, { threshold: 0.35 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  });
  const ease = (x: number) => x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  const out = (x: number) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);
  const de = $derived(lang === "de");
  const nf = (v: number, d = 0) => v.toLocaleString(de ? "de-DE" : "en-US", { maximumFractionDigits: d });
  const smart = (v: number) => nf(v, Math.abs(v) < 10 && v % 1 ? 2 : Math.abs(v) < 100 && v % 1 ? 1 : 0);
  const tw = (s: string, size = 12.5) => s.length * size * 0.55;
  const ink: Record<Tone, string> = { accent: "var(--mint)", warn: "var(--warn)", muted: "var(--muted)", lilac: "var(--lilac-deep)", alert: "var(--rose)" };
  const fill: Record<Tone, string> = { accent: "var(--mint)", warn: "var(--warn)", muted: "var(--surface-3)", lilac: "var(--lilac)", alert: "var(--rose)" };
  const onFill = (t: Tone) => t === "muted" ? "var(--ink)" : "var(--bg)";
  // the drawing's width: the figure's inner width (clientWidth counts its 18 px padding on each side)
  const w = $derived(Math.max(260, W - 36));
  const narrow = $derived(w < 520);

  // ---------- timeline ----------
  const tl = $derived.by(() => {
    if (figure.type !== "timeline") return null;
    const f = figure, L = 14, R = 14, span = w - L - R;
    const x = f.axis === "duration"
      ? (v: number) => L + span * (Math.log10(Math.max(v, f.from)) - Math.log10(f.from)) / (Math.log10(f.to) - Math.log10(f.from))
      : (v: number) => L + span * (v - f.from) / (f.to - f.from);
    let ticks: { v: number; label: string }[];
    if (f.axis === "duration") ticks = DURATION_TICKS.filter(([v]) => v >= f.from * 0.999 && v <= f.to * 1.001).map(([v, l]) => ({ v, label: de ? l.de : l.en }));
    else {
      const range = f.to - f.from, maxTicks = narrow ? 4 : 7;
      const stepY = [1, 2, 5, 10, 20, 25, 50, 100].find(s => range / s <= maxTicks) ?? 100;
      ticks = [];
      for (let v = Math.ceil(f.from / stepY) * stepY; v <= f.to + 1e-9; v += stepY) ticks.push({ v, label: String(v) });
    }
    // rows top to bottom: a lane's label, its marks on a line, each of its spans as a band
    let y = 6;
    const lanes = f.lanes.map(l => {
      const top = y; y += l.label ? 20 : 0;
      let marks = null as null | { y: number; items: { x: number; label: string; sub: string; full: string; tone: Tone; anchor: "start" | "middle" | "end"; tier: number }[] };
      if (l.marks.length) {
        // labels go where they fit: centred on their mark, else leaning in, and on a further tier when a neighbour
        // already holds the space (marks days apart on a decade's axis sit on top of each other)
        const placed: [number, number][][] = [];
        const items = [...l.marks].sort((a, b) => a.at - b.at).map(m => {
          // a sub too long for the drawing is shortened; its full text stays in the tooltip
          const maxW = w * 0.62, sub = tw(m.sub, 11.5) > maxW ? m.sub.slice(0, Math.max(8, Math.floor(maxW / (11.5 * 0.55)) - 1)).trimEnd() + "…" : m.sub;
          const mx = x(m.at), wd = Math.max(tw(m.label, 13), tw(sub, 11.5)) + 6;
          const box = (an: "start" | "middle" | "end"): [number, number] => an === "middle" ? [mx - wd / 2, mx + wd / 2] : an === "start" ? [mx - 6, mx + wd] : [mx - wd, mx + 6];
          const fits = (r: [number, number]) => r[0] >= 2 && r[1] <= w - 2;
          const free = (r: [number, number], t: number) => !(placed[t] ?? []).some(q => r[0] < q[1] + 8 && q[0] < r[1] + 8);
          const all = ["middle", "start", "end"] as const;
          let pick: { an: "start" | "middle" | "end"; t: number } | null = null;
          // first any tier where it fits inside the drawing, only then one where it hangs over
          for (let t = 0; t < 4 && !pick; t++) for (const an of all) if (fits(box(an)) && free(box(an), t)) { pick = { an, t }; break; }
          for (let t = 0; t < 4 && !pick; t++) for (const an of mx > w / 2 ? (["end", "start"] as const) : (["start", "end"] as const)) if (free(box(an), t)) { pick = { an, t }; break; }
          pick ??= { an: mx > w / 2 ? "end" : "start", t: 3 };
          (placed[pick.t] ??= []).push(box(pick.an));
          return { x: mx, label: m.label, sub, full: m.sub, tone: m.tone, anchor: pick.an, tier: pick.t };
        });
        const tiers = Math.max(...items.map(i => i.tier)) + 1;
        const my = y + 22 + (tiers - 1) * 15;
        marks = { y: my, items };
        y = my + 28 + (tiers - 1) * 14;
      }
      const spans = l.spans.map(s => {
        const h = 8 + s.size * 52, x0 = x(s.from), x1 = s.open ? w - R : x(s.to);
        const inside = h >= 24 && tw(s.label, 13) + 24 < x1 - x0;
        // a label beside a band near the right edge ends at the band's end instead
        const lx = x0 + tw(s.label, 12.5) > w - R ? Math.max(L, x1 - tw(s.label, 12.5)) : x0;
        const row = { y: y + (inside ? 0 : 18), h, x0, x1, lx, label: s.label, tone: s.tone, open: s.open, inside };
        y = row.y + h + 10;
        return row;
      });
      y += 8;
      return { top, label: l.label, marks, spans };
    });
    const axisY = y + 4;
    const now = f.now != null ? x(f.now) : null;
    return { x, ticks, lanes, axisY, h: axisY + 22, L, R, now };
  });
  const sweep = $derived(tl ? tl.L + (w - tl.L - tl.R) * ease(k) : 0);

  // ---------- units ----------
  let view = $state(0);
  const un = $derived.by(() => {
    if (figure.type !== "units") return null;
    const f = figure, cols = f.of <= 100 ? 10 : f.of <= 300 ? 20 : narrow ? 20 : 30;
    const big = f.of <= 30 ? 30 : 16, gw = narrow ? w : Math.min(w * 0.62, cols * big), cell = Math.min(big, gw / cols), rows = Math.ceil(f.of / cols);
    return { cols, cell, rows, gw: cols * cell, gh: rows * cell };
  });
  const cur = $derived(figure.type === "units" ? figure.views[Math.min(view, figure.views.length - 1)] : null);

  // ---------- change ----------
  const ch = $derived.by(() => {
    if (figure.type !== "change") return null;
    const f = figure, pct = f.unit === "%";
    const max = pct && f.rows.every(r => r.a <= 100 && r.b <= 100) ? 100 : Math.max(...f.rows.flatMap(r => [r.a, r.b])) * 1.08;
    const min = Math.min(0, ...f.rows.flatMap(r => [r.a, r.b]));
    const labelW = narrow ? 0 : Math.min(220, Math.max(...f.rows.map(r => tw(r.label, 13))) + 16);
    const valW = Math.max(...f.rows.map(r => tw(`${smart(r.b)} ${f.unit} (×0.0)`, 12.5)));
    const x0 = labelW + 8, x1 = w - Math.min(w * 0.45, valW + 16);
    // rows of very different size (tonnes of copper beside tonnes of lithium) each get their own scale: what the
    // figure shows is how far each one moves, and one shared axis would flatten the small ones to a dot
    const tops = f.rows.map(r => Math.max(Math.abs(r.a), Math.abs(r.b)) || 1);
    const own = Math.max(...tops) / Math.min(...tops) > 8 && min >= 0;
    const x = (v: number, i = 0) => own ? x0 + (x1 - x0) * v / (tops[i] * 1.08) : x0 + (x1 - x0) * (v - min) / (max - min);
    const rowH = narrow ? 52 : 40;
    return { x, x0, x1, rowH, top: 30, h: 30 + f.rows.length * rowH + (own ? 4 : 22), labelW, own, ticks: own ? [] : [min, (min + max) / 2, max] };
  });

  // ---------- flow ----------
  const fl = $derived.by(() => {
    if (figure.type !== "flow") return null;
    const n = figure.steps.length, steps = figure.steps, fw = figure.forward, bk = figure.back;
    // across only when every box holds its words and every gap its arrow labels; otherwise down, labels beside the arrows
    const need = Math.max(...steps.map(s => Math.max(tw(s.name, 13.5), tw(s.sub ?? "", 11.5)))) + 20;
    const gapNeed = Math.max(44, ...[...fw, ...bk].map(l => tw(l ?? "", 12) + 16));
    const bw = Math.min(170, (w - (n - 1) * gapNeed) / n);
    if (bw >= need) {
      const gap = (w - n * bw) / Math.max(1, n - 1);
      return { vertical: false, n, boxH: 62, gap, h: 140, ax: 0, bx: 0, lx: 0, cut: (l: string) => l, pos: steps.map((_, i) => ({ x: i * (bw + gap), y: 38, w: bw })) };
    }
    const boxH = 50, gap = bk.some(Boolean) ? 66 : 50, vw = Math.min(w, Math.max(180, need)), ax = 26, bx = 44, lx = bk.some(Boolean) ? 60 : 42;
    const room = w - lx - 4, cut = (l: string) => tw(l, 12) <= room ? l : l.slice(0, Math.max(6, Math.floor(room / (12 * 0.55)) - 1)).trimEnd() + "…";
    return { vertical: true, n, boxH, gap, h: n * boxH + (n - 1) * gap + 8, ax, bx, lx, cut, pos: steps.map((_, i) => ({ x: 0, y: 4 + i * (boxH + gap), w: vw })) };
  });
  // the packet: forward along every gap, then back along every gap that has a return
  const packet = $derived.by(() => {
    if (!fl || figure.type !== "flow" || k <= 0 || k >= 1) return null;
    const legs: { a: [number, number]; b: [number, number]; back: boolean }[] = [];
    const p = fl.pos;
    for (let i = 0; i < fl.n - 1; i++) legs.push(fl.vertical
      ? { a: [fl.ax, p[i].y + fl.boxH + 4], b: [fl.ax, p[i + 1].y - 4], back: false }
      : { a: [p[i].x + p[i].w + 6, 64], b: [p[i + 1].x - 6, 64], back: false });
    if (figure.back.length) for (let i = fl.n - 2; i >= 0; i--) if (figure.back[i]) legs.push(fl.vertical
      ? { a: [fl.bx, p[i + 1].y - 4], b: [fl.bx, p[i].y + fl.boxH + 4], back: true }
      : { a: [p[i + 1].x - 6, 96], b: [p[i].x + p[i].w + 6, 96], back: true });
    const t = k * legs.length, i = Math.min(legs.length - 1, Math.floor(t)), f = ease(t - i), L = legs[i];
    return { x: L.a[0] + (L.b[0] - L.a[0]) * f, y: L.a[1] + (L.b[1] - L.a[1]) * f, back: L.back };
  });

  // ---------- scale ----------
  const sc = $derived.by(() => {
    if (figure.type !== "scale") return null;
    const items = [...figure.items].sort((a, b) => b.value - a.value), big = items[0].value;
    const side = Math.min(narrow ? w * 0.55 : 230, 230), gap = 28;
    const sides = items.map(it => Math.max(2.5, side * Math.sqrt(it.value / big)));
    const lw = items.map(it => Math.max(tw(`${smart(it.value)} ${figure.unit}`, 14), tw(it.label, 12.5), tw(it.sub, 11.5)));
    // side by side, bottom-aligned; what does not fit starts a second row below
    const rows: { x: number; s: number; label: string; value: number; sub: string }[][] = [[]];
    let x = 0;
    items.forEach((it, i) => {
      const slot = Math.max(sides[i], lw[i]);
      if (x > 0 && x + slot > w) { rows.push([]); x = 0; }
      rows[rows.length - 1].push({ x, s: sides[i], ...it });
      x += slot + gap;
    });
    let top = 0;
    const boxes = rows.flatMap(r => { const base = top + Math.max(...r.map(b => b.s)); top = base + 66; return r.map(b => ({ ...b, base })); });
    return { boxes, h: top - 8 };
  });

  // ---------- photo ----------
  const pic = $derived(figure.type === "photo" ? pictures[figure.pic - 1] ?? null : null);
  let picRatio = $state(3 / 2);
</script>

{#if figure.type === "quote"}
  <figure class="fig fig-quote" bind:this={el}>
    <blockquote>{figure.text}</blockquote>
    {#if figure.by || figure.cite.length}<figcaption>{figure.by}{@render cites(figure.cite)}</figcaption>{/if}
  </figure>
{:else if figure.type === "note"}
  <aside class="fig fig-note" bind:this={el}>
    {#if figure.title}<b>{figure.title}</b>{/if}
    <p>{figure.text}</p>
  </aside>
{:else if figure.type === "photo"}
  {#if pic}
    <figure class="fig fig-photo" bind:this={el}>
      <div class="fig-photo-box" style:--ar={picRatio}><Pic src={pic.src} fit="cover" sizes="(min-width: 900px) 680px, 100vw" onsize={(r) => (picRatio = Math.max(0.75, Math.min(2.2, r)))} /></div>
      <figcaption>{figure.caption || pic.caption}{#if pic.credit}<small>{pic.credit}</small>{/if}</figcaption>
    </figure>
  {/if}
{:else}
  <figure class="fig fig-{figure.type}" class:shown bind:this={el} bind:clientWidth={W}>
    {#if figure.title}<h4>{figure.title}</h4>{/if}
    {#if figure.sub}<p class="fig-sub">{figure.sub}</p>{/if}

    {#if tl && figure.type === "timeline"}
      <svg viewBox="0 0 {w} {tl.h}" width={w} height={tl.h} role="img" aria-label={figure.title || "Timeline"}>
        <defs>
          <clipPath id="tl-clip-{uid}"><rect x="0" y="0" width={sweep} height={tl.h} /></clipPath>
          {#each tl.lanes as lane, li}{#each lane.spans as s, si}{#if s.open}
            <linearGradient id="tl-fade-{uid}-{li}-{si}" gradientUnits="userSpaceOnUse" x1={s.x0} x2={s.x1} y1="0" y2="0">
              <stop offset="0" stop-color={fill[s.tone]} /><stop offset=".55" stop-color={fill[s.tone]} /><stop offset="1" stop-color={fill[s.tone]} stop-opacity=".06" />
            </linearGradient>
          {/if}{/each}{/each}
        </defs>
        <g class="tl-grid">{#each tl.ticks as t}<line x1={tl.x(t.v)} x2={tl.x(t.v)} y1="0" y2={tl.axisY} />{/each}</g>
        {#if tl.now != null}<g class="tl-now"><line x1={tl.now} x2={tl.now} y1="0" y2={tl.axisY} /><text x={tl.now > w - 60 ? tl.now - 5 : tl.now + 5} y={tl.axisY - 4} text-anchor={tl.now > w - 60 ? "end" : "start"}>{de ? "Heute" : "Today"}</text></g>{/if}
        <g clip-path="url(#tl-clip-{uid})">
          {#each tl.lanes as lane, li}
            {#if lane.marks}<line class="tl-rail" x1={tl.L} x2={w - tl.R} y1={lane.marks.y} y2={lane.marks.y} />{/if}
            {#each lane.spans as s, si}
              <rect x={s.x0} y={s.y} width={Math.max(2, s.x1 - s.x0)} height={s.h} rx={Math.min(6, s.h / 2)} fill={s.open ? `url(#tl-fade-${uid}-${li}-${si})` : fill[s.tone]}><title>{s.label}</title></rect>
            {/each}
          {/each}
        </g>
        {#each tl.lanes as lane}
          {#if lane.label}<text class="tl-lane" x={tl.L} y={lane.top + 13}>{lane.label}</text>{/if}
          {#if lane.marks}{#each lane.marks.items as m}
            {@const on = sweep >= m.x - 1}
            <g class="tl-mark" class:on>
              <circle cx={m.x} cy={lane.marks.y} r="6.5" fill="var(--surface)" stroke={ink[m.tone]} stroke-width="3"><title>{m.label}{m.full ? `: ${m.full}` : ""}</title></circle>
              {#if m.tier}<line class="tl-tick" x1={m.x} x2={m.x} y1={lane.marks.y - 26 - (m.tier - 1) * 15} y2={lane.marks.y - 8} />{/if}
              <text x={m.anchor === "start" ? m.x - 6 : m.anchor === "end" ? m.x + 6 : m.x} y={lane.marks.y - 13 - m.tier * 15} text-anchor={m.anchor} class="tl-ml" fill={ink[m.tone]}>{m.label}</text>
              {#if m.sub}<text x={m.anchor === "start" ? m.x - 6 : m.anchor === "end" ? m.x + 6 : m.x} y={lane.marks.y + 23 + m.tier * 14} text-anchor={m.anchor} class="tl-ms">{m.sub}</text>{/if}
            </g>
          {/each}{/if}
          {#each lane.spans as s}
            {@const on = sweep >= Math.min(s.x1, s.x0 + 80) || k >= 1}
            {#if s.inside}<text class="tl-sl in" class:on x={s.x0 + 12} y={s.y + s.h / 2 + 4.5} fill={onFill(s.tone)}>{s.label}</text>
            {:else}<text class="tl-sl" class:on x={s.lx} y={s.y - 6} fill={ink[s.tone]}>{s.label}</text>{/if}
          {/each}
        {/each}
        {#if k > 0 && k < 1}<line class="tl-head" x1={sweep} x2={sweep} y1="0" y2={tl.axisY} />{/if}
        <g class="tl-axis">{#each tl.ticks as t, i}<text x={tl.x(t.v)} y={tl.axisY + 16} text-anchor={i === 0 && tl.x(t.v) < tl.L + 20 ? "start" : tl.x(t.v) > w - tl.R - 20 ? "end" : "middle"}>{t.label}</text>{/each}</g>
      </svg>
    {:else if un && cur && figure.type === "units"}
      {#if figure.views.length > 1}
        <div class="seg fig-seg" role="group" aria-label={figure.title || "Views"}>
          {#each figure.views as v, i}<button type="button" aria-pressed={i === view} onclick={() => (view = i)}>{v.label}</button>{/each}
        </div>
      {/if}
      <div class="un-wrap" class:narrow>
        <svg viewBox="0 0 {un.gw} {un.gh}" width={un.gw} height={un.gh} role="img" aria-label="{cur.n} of {cur.of} {figure.unit}">
          {#each { length: figure.of } as _, i}
            {@const c = i % un.cols}{@const r = Math.floor(i / un.cols)}
            <circle class="un-dot" class:on={shown && i < cur.n} class:na={i >= cur.of} cx={c * un.cell + un.cell / 2} cy={r * un.cell + un.cell / 2} r={un.cell * 0.36}
              style:--d="{(c + r) * (figure.of > 300 ? 4 : 9)}ms" style:--on={fill[cur.tone]} />
          {/each}
        </svg>
        <div class="un-read">
          <b style:color={ink[cur.tone]}>{nf(cur.n)}</b><span class="un-of">{de ? "von" : "of"} {nf(cur.of)} {figure.unit}{cur.of !== figure.of ? (de ? " mit Antwort" : " who answered") : ""}</span>
          {#if cur.text}<p>{cur.text}</p>{/if}
          <span class="un-pct">{nf(cur.n / cur.of * 100, cur.n / cur.of < 0.1 ? 1 : 0)} %</span>
        </div>
      </div>
    {:else if ch && figure.type === "change"}
      <svg viewBox="0 0 {w} {ch.h}" width={w} height={ch.h} role="img" aria-label={figure.title || "Change"}>
        <g class="ch-key"><circle cx={ch.x0 + 6} cy="10" r="5" /><text x={ch.x0 + 16} y="14">{figure.from}</text><circle class="b" cx={ch.x0 + 40 + tw(figure.from, 12)} cy="10" r="5" /><text x={ch.x0 + 50 + tw(figure.from, 12)} y="14">{figure.to}</text></g>
        {#each ch.ticks as t}<line class="ch-grid" x1={ch.x(t)} x2={ch.x(t)} y1={ch.top - 6} y2={ch.h - 18} /><text class="ch-tick" x={ch.x(t)} y={ch.h - 4} text-anchor="middle">{smart(t)}{figure.unit === "%" ? "%" : ""}</text>{/each}
        {#each figure.rows as r, i}
          {@const y = ch.top + i * ch.rowH + (narrow ? 34 : 20)}{@const f = out(k * 1.25 - i * 0.08)}{@const xb = ch.x(r.a + (r.b - r.a) * f, i)}
          <text class="ch-label" x={narrow ? ch.x0 : 0} y={narrow ? y - 14 : y + 4.5}>{r.label}</text>
          <line class="ch-line" x1={ch.x(r.a, i)} x2={xb} y1={y} y2={y} />
          <circle class="ch-a" cx={ch.x(r.a, i)} cy={y} r="6"><title>{figure.from}: {smart(r.a)} {figure.unit}</title></circle>
          <circle class="ch-b" cx={xb} cy={y} r="6.5"><title>{figure.to}: {smart(r.b)} {figure.unit}</title></circle>
          <text class="ch-v" class:on={f > 0.9} x={Math.max(ch.x(r.a, i), ch.x(r.b, i)) + 12} y={y + 4.5}>{smart(r.b)}{figure.unit === "%" ? "%" : figure.unit ? ` ${figure.unit}` : ""}{ch.own && r.a ? ` (×${nf(r.b / r.a, 1)})` : ""}</text>
          {#if Math.abs(ch.x(r.b, i) - ch.x(r.a, i)) > 34 && Math.min(ch.x(r.a, i), ch.x(r.b, i)) - tw(smart(r.a), 12) - 10 > (narrow ? 0 : ch.labelW)}<text class="ch-va" x={Math.min(ch.x(r.a, i), ch.x(r.b, i)) - 10} y={y + 4.5} text-anchor="end">{smart(r.a)}</text>{/if}
        {/each}
      </svg>
    {:else if fl && figure.type === "flow"}
      <svg viewBox="0 0 {w} {fl.h}" width={w} height={fl.h} role="img" aria-label={figure.title || "Flow"}>
        <defs>
          <marker id="fl-a-{uid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="var(--mint)" /></marker>
          <marker id="fl-b-{uid}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="var(--lilac-deep)" /></marker>
        </defs>
        {#each figure.steps as s, i}
          {@const p = fl.pos[i]}
          <g class="fl-step">
            <rect x={p.x + 1} y={p.y} width={p.w - 2} height={fl.boxH} rx="12" />
            <text class="fl-name" x={p.x + p.w / 2} y={p.y + (s.sub ? fl.boxH / 2 - 3 : fl.boxH / 2 + 5)} text-anchor="middle">{s.name}</text>
            {#if s.sub}<text class="fl-sub" x={p.x + p.w / 2} y={p.y + fl.boxH / 2 + 14} text-anchor="middle">{s.sub}</text>{/if}
          </g>
          {#if i < fl.n - 1}
            {@const q = fl.pos[i + 1]}
            {#if fl.vertical}
              {@const mid = (p.y + fl.boxH + q.y) / 2}{@const two = !!(figure.forward[i] && figure.back[i])}
              <line class="fl-fw" x1={fl.ax} x2={fl.ax} y1={p.y + fl.boxH + 4} y2={q.y - 6} marker-end="url(#fl-a-{uid})" />
              {#if figure.forward[i]}<text class="fl-l fw" x={fl.lx} y={mid + (two ? -4 : 4)}>{fl.cut(figure.forward[i])}<title>{figure.forward[i]}</title></text>{/if}
              {#if figure.back[i]}
                <line class="fl-bk" x1={fl.bx} x2={fl.bx} y1={q.y - 4} y2={p.y + fl.boxH + 6} marker-end="url(#fl-b-{uid})" />
                <text class="fl-l bk" x={fl.lx} y={mid + (two ? 13 : 4)}>{fl.cut(figure.back[i])}<title>{figure.back[i]}</title></text>
              {/if}
            {:else}
              <line class="fl-fw" x1={p.x + p.w + 6} x2={q.x - 8} y1="64" y2="64" marker-end="url(#fl-a-{uid})" />
              {#if figure.forward[i]}<text class="fl-l fw" x={(p.x + p.w + q.x) / 2} y="54" text-anchor="middle">{figure.forward[i]}</text>{/if}
              {#if figure.back[i]}
                <line class="fl-bk" x1={q.x - 6} x2={p.x + p.w + 8} y1="96" y2="96" marker-end="url(#fl-b-{uid})" />
                <text class="fl-l bk" x={(p.x + p.w + q.x) / 2} y="114" text-anchor="middle">{figure.back[i]}</text>
              {/if}
            {/if}
          {/if}
        {/each}
        {#if packet}<g class="fl-pkt" class:back={packet.back} transform="translate({packet.x} {packet.y})"><rect x="-7" y="-9" width="14" height="18" rx="2.5" /><path d="M-3.5 -3 h7 M-3.5 1 h7 M-3.5 5 h4" /></g>{/if}
      </svg>
    {:else if sc && figure.type === "scale"}
      <svg viewBox="0 0 {w} {sc.h}" width={w} height={sc.h} role="img" aria-label={figure.title || "Scale"}>
        {#each sc.boxes as b, i}
          {@const g = out(k * (1 + sc.boxes.length * 0.35) - i * 0.35)}{@const s = Math.max(i === sc.boxes.length - 1 && b.s < 3 ? 3 : 0, b.s * g)}
          <rect class="sc-box" class:first={i === 0} x={b.x} y={b.base - s} width={s} height={s} rx={Math.min(4, s / 6)}><title>{b.label}: {smart(b.value)} {figure.unit}</title></rect>
          <text class="sc-v" class:on={g > 0.5} x={b.x} y={b.base + 18}>{smart(b.value)} {figure.unit}</text>
          <text class="sc-l" class:on={g > 0.5} x={b.x} y={b.base + 34}>{b.label}</text>
          {#if b.sub}<text class="sc-s" class:on={g > 0.5} x={b.x} y={b.base + 49}>{b.sub}</text>{/if}
        {/each}
      </svg>
    {:else if figure.type === "table"}
      <div class="fig-scroll">
        <table class="fig-table">
          <thead><tr>{#each figure.columns as c}<th>{c}</th>{/each}</tr></thead>
          <tbody>{#each figure.rows as r}<tr>{#each r as c, i}{#if i === 0}<th scope="row">{c}</th>{:else}<td>{c}</td>{/if}{/each}</tr>{/each}</tbody>
        </table>
      </div>
    {/if}

    {#if figure.note || figure.cite.length || DUR[figure.type]}
      <p class="fig-foot">{figure.note}{@render cites(figure.cite)}{#if DUR[figure.type] && !reduced && shown}<button class="link-btn fig-replay" type="button" onclick={play}>{de ? "Noch einmal" : "Replay"}</button>{/if}</p>
    {/if}
  </figure>
{/if}

{#snippet cites(ns: number[])}{#each ns as n}<button type="button" class="cite" onclick={() => oncite?.(n)} aria-label="{de ? 'Quelle' : 'Source'} {n}">{n}</button>{/each}{/snippet}
