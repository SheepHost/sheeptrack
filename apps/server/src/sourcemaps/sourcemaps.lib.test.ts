import { test } from 'node:test';
import assert from 'node:assert/strict';
import { frameUrls, mapStack, parseR8, pickMapFile, retrace, safeFileName } from './sourcemaps.lib.js';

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
    '\tat helper.Inlined.load(SourceFile:6)', 'Caused by: com.shop.CartViewModel: inner', '\tat x.y.z(Unknown Source)',
  ].join('\n'));
});

test('safeFileName refuses traversal', () => {
  assert.ok(safeFileName('assets/app.js.map') && safeFileName('mapping.txt'));
  for (const n of ['../x.map', '/etc/passwd', 'a/../b.map', 'a b.map', '']) assert.ok(!safeFileName(n), n);
});
