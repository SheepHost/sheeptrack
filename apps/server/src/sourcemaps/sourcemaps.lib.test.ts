import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampStack, frameUrls, mapStack, parseFrame, parseR8, pickMapFile, retrace, safeFileName } from './sourcemaps.lib.js';

test('frameUrls / pickMapFile pair a script URL with its uploaded map', () => {
  const stack = 'TypeError: x\n    at boom (https://shop.example.com/assets/app-1a2b.js:1:42)\n    at https://shop.example.com/assets/vendor.js:3:4\n    at Object.run@https://cdn.x/y.js:9:9';
  assert.deepEqual(frameUrls(stack), ['https://shop.example.com/assets/app-1a2b.js', 'https://shop.example.com/assets/vendor.js', 'https://cdn.x/y.js']);
  const files = ['assets/app-1a2b.js.map', 'assets/vendor.js.map', 'mapping.txt'];
  assert.equal(pickMapFile('https://shop.example.com/assets/app-1a2b.js?v=3', files), 'assets/app-1a2b.js.map');
  assert.equal(pickMapFile('https://cdn.x/y.js', files), undefined);
});

test('mapStack rewrites mapped frames only', () => {
  const lookup = (url: string) => url.endsWith('app.js') ? { originalPositionFor: (p: { line: number; column: number }) => ({ source: 'src/cart.ts', line: p.line + 10, column: p.column, name: 'addToCart' }) } : undefined;
  const out = mapStack('Error: x\n    at a (https://h/app.js:2:5)\n    at b (https://h/other.js:1:1)', lookup);
  assert.equal(out, 'Error: x\n    at addToCart (src/cart.ts:12:5)\n    at b (https://h/other.js:1:1)');
});

const MAPPING = `# compiler: R8
com.shop.CartViewModel -> a.b:
    int count -> a
    12:14:void addItem(com.shop.Item) -> c
    20:20:void clear() -> c
com.shop.Repo -> a.c:
    1:1:void <init>() -> <init>
    5:9:void helper.Inlined.load():77:80 -> d
`;

test('retrace restores class and method names from mapping.txt', () => {
  const m = parseR8(MAPPING);
  const stack = ['java.lang.IllegalStateException: boom', '\tat a.b.c(SourceFile:13)', '\tat a.b.c(SourceFile:20)', '\tat a.c.d(SourceFile:6)', 'Caused by: a.b: inner', '\tat x.y.z(Unknown Source)'].join('\n');
  assert.equal(retrace(stack, m), [
    'java.lang.IllegalStateException: boom', '\tat com.shop.CartViewModel.addItem(SourceFile:13)', '\tat com.shop.CartViewModel.clear(SourceFile:20)',
    '\tat helper.Inlined.load(SourceFile:78)', 'Caused by: com.shop.CartViewModel: inner', '\tat x.y.z(Unknown Source)',
  ].join('\n'));
});

test('safeFileName refuses traversal', () => {
  assert.ok(safeFileName('assets/app.js.map') && safeFileName('mapping.txt'));
  for (const n of ['../x.map', '/etc/passwd', 'a/../b.map', 'a b.map', '']) assert.ok(!safeFileName(n), n);
});

// Real R8 output: `from:to:type name(args):origStart:origEnd -> obfuscated` (the original range is what the source lines are).
const R8_REAL = `# compiler: R8
com.shop.Cart -> a.d:
    1:3:void foo():10:12 -> a
    4:4:void bar():20 -> a
    5:9:void helper.Inlined.load():77:80 -> b
    12:12:void <init>():30:30 -> <init>
    void noLines() -> c
`;

test('retrace maps the obfuscated line back to the original one: origStart + (n - from)', () => {
  const m = parseR8(R8_REAL);
  const at = (name: string, n: number) => retrace(`\tat a.d.${name}(SourceFile:${n})`, m);
  assert.equal(at('a', 1), '\tat com.shop.Cart.foo(SourceFile:10)');
  assert.equal(at('a', 2), '\tat com.shop.Cart.foo(SourceFile:11)');
  assert.equal(at('a', 3), '\tat com.shop.Cart.foo(SourceFile:12)', 'last line of the range');
  assert.equal(at('a', 4), '\tat com.shop.Cart.bar(SourceFile:20)', 'single original line (":20" only)');
  assert.equal(at('b', 5), '\tat helper.Inlined.load(SourceFile:77)');
  assert.equal(at('b', 7), '\tat helper.Inlined.load(SourceFile:79)');
  assert.equal(at('b', 9), '\tat helper.Inlined.load(SourceFile:80)', 'never past origEnd (the minified range is longer than the original one)');
  assert.equal(at('<init>', 12), '\tat com.shop.Cart.<init>(SourceFile:30)');
});

test('retrace keeps the line it was given when no range covers it or the mapping has no original range', () => {
  const m = parseR8(R8_REAL);
  assert.equal(retrace('\tat a.d.a(SourceFile:99)', m), '\tat com.shop.Cart.foo(SourceFile:99)', 'outside every range: name from the first entry, line untouched');
  assert.equal(retrace('\tat a.d.c(SourceFile:5)', m), '\tat com.shop.Cart.noLines(SourceFile:5)');
  assert.equal(retrace('\tat a.d.a(Native Method)', m), '\tat com.shop.Cart.foo(Native Method)', 'no line number at all');
  assert.equal(retrace('\tat a.d.a(SourceFile:0)', m), '\tat com.shop.Cart.foo(SourceFile:0)');
});

test('parseR8 stores the original range of a mapping line', () => {
  const e = parseR8(R8_REAL).classes.get('a.d')!.methods.get('a')!;
  assert.deepEqual(e.map((x) => [x.from, x.to, x.origStart, x.origEnd]), [[1, 3, 10, 12], [4, 4, 20, 20]]);
});

// ---------- frame parsing ----------
/** The regex parseFrame replaced, kept as the oracle of the equivalence test below. */
const OLD_FRAME = /^(.*?)((?:[a-z][a-z0-9+.-]*:\/\/)?[^\s()@]+?):(\d+):(\d+)(\)?)\s*$/i;

test('parseFrame reads the usual frame shapes', () => {
  const f = (l: string) => { const r = parseFrame(l); return r && [r.prefix, r.url, r.line, r.column]; };
  assert.deepEqual(f('    at boom (https://h/a.js?v=1:12:34)'), ['    at boom (', 'https://h/a.js?v=1', 12, 34]);
  assert.deepEqual(f('    at https://h/a.js:1:2'), ['    at ', 'https://h/a.js', 1, 2]);
  assert.deepEqual(f('run@https://h/a.js:7:8  '), ['run@', 'https://h/a.js', 7, 8], 'trailing spaces');
  assert.deepEqual(f('http://localhost:8080/a.js:3:4'), ['', 'http://localhost:8080/a.js', 3, 4]);
  assert.deepEqual(f('a.js:1:2:3:4'), ['', 'a.js:1:2', 3, 4], 'the last two numbers are the position');
  for (const l of ['', ':1:2', 'a.js:1', 'a.js:1:', 'a.js::2', 'a.js:x:2', 'a.js:1:2))', 'at (:1:2)', '    at <anonymous>', 'Error: boom', '1:2']) assert.equal(parseFrame(l), null, JSON.stringify(l));
});

test('parseFrame agrees with the regex it replaced on a deterministic corpus', () => {
  const alphabet = ['a', 'b', '.', 'js', ':', ':', '1', '23', ' ', '(', ')', '@', 'at ', 'https://', 'x/', '\t'];
  let seed = 12345;
  const rnd = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 8) % n; };
  let matched = 0;
  for (let i = 0; i < 20_000; i++) {
    const piece = (n: number) => { let t = ''; for (let k = rnd(n); k >= 0; k--) t += alphabet[rnd(alphabet.length)]; return t; };
    // Half random noise, half "prefix + url + :line:column + tail" with random pieces, so that many lines are (near) frames.
    const line = i % 2 ? piece(14) : `${piece(5)}${piece(6)}:${rnd(3) ? rnd(100) : piece(2)}:${rnd(3) ? rnd(100) : piece(2)}${piece(3)}`;
    const old = OLD_FRAME.exec(line);
    const now = parseFrame(line);
    assert.equal(now === null, old === null, JSON.stringify(line));
    if (old && now) { matched++; assert.deepEqual([now.prefix, now.url, now.line, now.column], [old[1], old[2], Number(old[3]), Number(old[4])], JSON.stringify(line)); }
  }
  assert.ok(matched > 200, `the corpus exercises matching lines (${matched})`);
});

test('clampStack bounds size and line count; a stack within the bounds is unchanged', () => {
  assert.equal(clampStack('a\nb'), 'a\nb');
  assert.equal(clampStack('x'.repeat(30_000)).length, 1_000, 'a line is cut at 1000 characters');
  assert.equal(clampStack('\n'.repeat(500)).split('\n').length, 200);
  assert.ok(clampStack(`${'y'.repeat(900)}\n`.repeat(100)).length <= 20_000);
});

test('performance: 100 stacks of 20 KB (the most one issue detail may carry) are processed in linear time', () => {
  // Hostile shapes for a backtracking regex: long frame-like lines with many ":" and digits, and long unmatched runs.
  const shapes = [
    (i: number) => Array.from({ length: 20 }, (_, n) => `    at ${'fn'.repeat(200)} (https://h/${'x'.repeat(480)}${i}.js:${n}:1)`).join('\n'),
    (i: number) => Array.from({ length: 20 }, () => `    at ${'a:'.repeat(480)}${i}`).join('\n'),
    (i: number) => Array.from({ length: 20 }, () => `    at ${'1:'.repeat(490)}${i}:1`).join('\n'),
    (i: number) => Array.from({ length: 20 }, () => `    at ${'a.'.repeat(490)}b(${i}`).join('\n'),
    (i: number) => Array.from({ length: 20 }, () => `${' '.repeat(990)}${i}:1:1`).join('\n'),
  ];
  const map = parseR8('a.b -> c.d:\n    1:2:void m():5:6 -> e\n');
  const t0 = performance.now();
  for (const shape of shapes) {
    for (let i = 0; i < 100; i++) {
      const stack = shape(i);
      frameUrls(stack);
      mapStack(stack, () => undefined);
      retrace(stack, map);
    }
  }
  const ms = performance.now() - t0;
  // Was ~2 s per shape (100 stacks) before the rewrite; linear scans take a few ms. The bound is generous on purpose.
  assert.ok(ms < 1_500, `500 stacks took ${Math.round(ms)} ms`);
});
