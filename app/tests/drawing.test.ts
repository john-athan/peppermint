// Owned by oss-kit (templates/shared/drawing). Change it there and run `oss sync-tooling`, never in a copy.
// Claude is always a stub here. The rendering is tested only where the machine has a converter.
import { expect, test } from 'bun:test';
import { draw, finish, GUIDE, parse, problems, shape, toPng, type Asker, type Order } from '../server/drawing/index.ts';

const ORDER: Order = { story: 'The disk took in 2.5 GB.', facts: 'usual: 204 MB, requests 2,284', series: { disk: { values: [1, null, 3, 4], zero: true } } };
const svg = (inner: string, h = 420): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 ${h}"><rect width="640" height="${h}" fill="#123"/>${inner}</svg>`;
const say = (text: string, attrs = 'x="60" y="100" font-size="32"'): string => svg(`<text ${attrs} font-family="Inter" fill="#fff">${text}</text>`);
const wrong = (s: string): string => problems(s, ORDER).join('\n');

test('a plain picture passes', () => {
  expect(problems(say('2.5 GB'), ORDER)).toEqual([]);
  expect(problems(say('2284 requests'), ORDER)).toEqual([]); // 2,284 in the facts
  expect(problems(svg('<defs><linearGradient id="a"><stop offset="0" stop-color="#fff"/></linearGradient></defs><circle cx="9" cy="9" r="5" fill="url(#a)"/>'), ORDER)).toEqual([]);
});

test('nothing but plain shapes gets through', () => {
  for (const bad of ['<script>alert(1)</script>', '<foreignObject></foreignObject>', '<image href="https://x.example/a.png"/>', '<use href="#a"/>', '<style>a{}</style>', '<animate/>', '<a></a>']) expect(wrong(svg(bad)), bad).not.toBe('');
  for (const bad of ['onload="x()"', 'style="fill:red"', 'fill="url(https://x.example/a)"', 'fill="url(file:///etc/passwd)"', 'xlink:href="x"']) expect(wrong(svg(`<rect width="5" height="5" ${bad}/>`)), bad).not.toBe('');
  expect(wrong(`<!DOCTYPE svg [<!ENTITY a SYSTEM "file:///etc/passwd">]>${svg('')}`)).not.toBe('');
  expect(wrong(svg('<!-- x -->'))).not.toBe('');
  expect(wrong(svg('<g><rect width="1" height="1"/>'))).not.toBe('');
  expect(wrong(svg('</g>'))).not.toBe('');
  expect(wrong(svg(`<path d="${'M0 0'.repeat(20000)}"/>`))).toContain('characters');
});

test('text must be true, short, readable and inside', () => {
  expect(wrong(say('9 TB'))).toContain('9');
  expect(wrong(say('one two three four five six seven eight nine ten eleven twelve thirteen', 'x="60" y="100" font-size="19"'))).toContain('13 words');
  expect(wrong(say('small', 'x="60" y="100" font-size="14"'))).toContain('14');
  expect(wrong(say('small', 'x="60" y="100"'))).toContain('16'); // no size is the default size
  expect(wrong(say('far too long for this place', 'x="400" y="100" font-size="40"'))).toContain('over the edge');
  expect(wrong(say('ends here', 'x="60" y="100" font-size="32" text-anchor="end"'))).toContain('over the edge');
  expect(wrong(say('Hi').replace('Inter', 'Comic Sans'))).toContain('Comic Sans');
  expect(wrong(svg('loose words'))).toContain('outside a text element');
  expect(wrong(svg('', 900))).toContain('viewBox');
});

test('measured shapes are drawn from the values: gaps stay gaps, bars start at zero', () => {
  const s = ORDER.series!;
  expect(shape('LINE(disk,0,0,300,100)', s)).toBe('M0 75M200 25L300 0');
  expect(shape('AREA(disk,0,0,300,100)', s)).toContain('L300 100L200 100Z');
  expect((shape('BARS(disk,0,0,400,100)', s) as string).match(/M/g)?.length).toBe(3);
  expect((shape('LASTBAR(disk,0,0,400,100)', s) as string).match(/M/g)?.length).toBe(1);
  expect(shape('BARS(high,0,0,200,100)', { high: { values: [90, 100], zero: false } })).toContain('V10'); // 90 of 100 is 90 % tall
  expect(shape('DOT(disk,0,0,300,100,6)', s)).toStartWith('M294 0a6 6');
  for (const bad of ['LINE(other,0,0,1,1)', 'LINE(disk,0,0,1)', 'LINE(disk,a,b,c,d)', 'M0 0 LINE(disk,0,0,1,1)']) expect(shape(bad, s), bad).toHaveProperty('wrong');
  expect(wrong(svg('<path d="LINE(other,0,0,1,1)"/>'))).toContain('no series "other"');
  expect(finish(svg('<path d="LINE(disk,0,0,300,100)" fill="none"/>'), ORDER).svg).toContain('d="M0 75M200 25L300 0"');
});

test('an answer is a picture, a verdict or nothing', () => {
  expect(parse(`Here:\n<alt>A &amp; B</alt>\n${svg('')}\nDone`)).toEqual({ alt: 'A & B', svg: svg('') });
  expect(parse('KEEP')).toBe('keep');
  expect(parse('**NONE**')).toBe('none');
  expect(parse('I like it')).toBeNull();
  expect(GUIDE).not.toMatch(new RegExp(`[${String.fromCharCode(0x2012)}-${String.fromCharCode(0x2015)}]`));
});

const good = `<alt>A disk</alt>${say('2.5 GB')}`;
const script = (...answers: string[]): { ask: Asker; seen: string[]; pngs: number[] } => {
  const seen: string[] = [];
  const pngs: number[] = [];
  return { seen, pngs, ask: async (_s, parts) => (seen.push(parts.map((p) => ('text' in p ? p.text : '')).join('\n')), pngs.push(parts.filter((p) => 'png' in p).length), answers[seen.length - 1] ?? 'NONE') };
};
const canRender = !!(Bun.which('rsvg-convert') || Bun.which('vips'));

test.if(canRender)('a picture is shown back at both sizes and sent only when it is kept', async () => {
  const a = script(good, 'KEEP');
  const kept = await draw(ORDER, a.ask);
  expect(kept.drawing?.alt).toBe('A disk');
  expect([...kept.drawing!.png.slice(1, 4)]).toEqual([80, 78, 71]);
  expect([kept.drawing!.width, kept.drawing!.height, kept.rounds]).toEqual([640, 420, 2]);
  expect(a.pngs).toEqual([0, 2]);
  const ruled = script(good, 'KEEP');
  await draw({ ...ORDER, rules: 'No faces.', lang: 'de' }, ruled.ask);
  for (const q of ruled.seen) expect(q).toContain('German.\nNo faces.');
  const never = await draw(ORDER, script(good, good, good, good).ask);
  expect(never).toMatchObject({ drawing: null, rounds: 4 });
  const fixed = script(`<alt>A disk</alt>${say('9 TB')}`, good, 'KEEP');
  expect((await draw(ORDER, fixed.ask)).drawing).not.toBeNull();
  expect(fixed.seen[1]).toContain('not in the facts: 9');
  expect((await toPng(say('2.5 GB'), 1))!.length).toBeGreaterThan(100);
});

test('it never throws and never waits past the limit', async () => {
  expect(await draw(ORDER, script('NONE').ask)).toMatchObject({ drawing: null, why: 'Claude left it out' });
  expect(await draw(ORDER, script('KEEP', 'KEEP', 'KEEP', 'KEEP').ask)).toMatchObject({ drawing: null }); // nothing was drawn yet
  expect(await draw(ORDER, async () => { throw new Error('offline'); })).toMatchObject({ drawing: null, why: 'offline' });
  const t0 = performance.now();
  expect(await draw(ORDER, () => new Promise(() => {}), { limitMs: 40 })).toMatchObject({ drawing: null, why: 'out of time' });
  expect(performance.now() - t0).toBeLessThan(2000);
});
