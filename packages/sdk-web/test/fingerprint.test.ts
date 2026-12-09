import { transformSync } from 'esbuild';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { normalizeErrorMessage, normalizeStackFrame, stackFrames } from '../src/fingerprint.js';
import { baseCfg, load, mockFetch, restoreHistory, tick, useTimers } from './helpers.js';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const v8 = (fn: string, file: string, pos = '1:2345', origin = 'https://shop.example.com') => `TypeError: boom\n    at ${fn} (${origin}/assets/${file}:${pos})\n    at https://shop.example.com/assets/vendor-aaaa1111.js:2:9`;

it('the same bug keeps one fingerprint input across deployments (minified names, hashed files, positions)', () => {
  const key = (stack: string) => stackFrames(stack, 3).join('|');
  const builds = [
    v8('Ut', 'index-Dk9HfQzL.js'), v8('e', 'index-BvX3Xq2P.js', '1:98765'), v8('xy', 'index-a1b2c3d4.js', '7:3'),
    v8('Ut', 'index-DkxHfQzL.js'), v8('async $e_', 'index-Dk9-HfQz.js'), v8('t', 'index-Zz8_HfqA.js', '1:2', 'https://preview-42.example.com'),
    v8('Ut', 'index-Dk9HfQzL.js?v=2#frag'), v8('Ut', 'index.0a1b2c3d4e5f.js'), v8('Ut', 'index.js'),
  ];
  expect(new Set(builds.map(key)).size).toBe(1);
  expect(key('Ut@https://x.test/assets/index-Dk9HfQzL.js:1:2345\nhandler@https://x.test/a.js:1:1')).toBe('?|/assets/index.js|handler|/a.js');
});

it('different bugs stay different; readable names and ordinary file names are kept', () => {
  const key = (stack: string) => stackFrames(stack, 3).join('|');
  const base = key(v8('Ut', 'index-Dk9HfQzL.js'));
  expect(key(v8('Ut', 'checkout-Dk9HfQzL.js'))).not.toBe(base);
  expect(key(v8('addToCart', 'index-Dk9HfQzL.js'))).not.toBe(base);
  expect(normalizeStackFrame('at handler (https://x.test/src/app.component.ts:1:1)')).toBe('handler|/src/app.component.ts');
  expect(normalizeStackFrame('at handler (https://x.test/src/jquery-3.6.0.min.js:1:1)')).toBe('handler|/src/jquery-3.6.0.min.js');
  expect(normalizeStackFrame('at handler (https://x.test/src/userProfile.js:1:1)')).toBe('handler|/src/userProfile.js');
});

it('edge inputs: empty or header-only stacks, junk lines, cap on frames, hashed URL in the message', () => {
  expect(stackFrames('', 3)).toEqual([]);
  expect(stackFrames('TypeError: boom', 3)).toEqual([]);
  expect(stackFrames('E: msg@home\n    at alpha (f.js:1:1)\n    at beta (g.js:2:2)\n    at gamma (h.js:3:3)', 2)).toEqual(['alpha|f.js', 'beta|g.js']);
  expect(normalizeStackFrame('   ')).toBe('');
  expect(normalizeErrorMessage('Failed to fetch dynamically imported module: https://x.test/assets/page-Dk9HfQzL.js.'))
    .toBe(normalizeErrorMessage('Failed to fetch dynamically imported module: https://y.test/assets/page-BvX3Xq2P.js.'));
  expect(normalizeErrorMessage('Loading chunk 12 failed (0x1F)')).toBe('Loading chunk 0 failed (X)');
  expect(normalizeErrorMessage('')).toBe('');
});

it('end to end: two builds of one bug send the same fingerprint, another bug a different one', async () => {
  const be = mockFetch(baseCfg());
  const sdk = await load();
  sdk.init('pk', { host: 'https://st.test', pageviews: false, vitals: false });
  await tick(10);
  const fire = (stack: string, message = 'x is undefined') =>
    dispatchEvent(new ErrorEvent('error', { message, error: Object.assign(new TypeError(message), { stack }) }));
  fire(v8('Ut', 'index-Dk9HfQzL.js', '1:2345'));
  fire(v8('e', 'index-BvX3Xq2P.js', '1:99'));
  fire(v8('Ut', 'other-BvX3Xq2P.js', '1:99'));
  await tick(5000);
  const fps = be.events().flatMap((c) => c.body.batch).filter((e: any) => e.event === '$error').map((e: any) => e.props.fingerprint);
  expect(fps).toHaveLength(3);
  expect(fps[0]).toBe(fps[1]);
  expect(fps[2]).not.toBe(fps[0]);
});

it('Chrome / Firefox / Safari / Dart frames: same function and path whatever the engine writes', () => {
  const f = normalizeStackFrame;
  // Chrome (V8)
  expect(f('    at addToCart (https://x.test/src/cart.js:10:5)')).toBe('addToCart|/src/cart.js');
  expect(f('    at https://x.test/src/cart.js:10:5')).toBe('?|/src/cart.js'); // anonymous
  expect(f('    at async addToCart (https://x.test/src/cart.js:10:5)')).toBe('addToCart|/src/cart.js');
  expect(f('    at new Cart (https://x.test/src/cart.js:10:5)')).toBe('Cart|/src/cart.js'); // `new` is not part of the name
  expect(f('    at Object.<anonymous> (/srv/app/server.js:10:5)')).toBe('Object.<anonymous>|/srv/app/server.js');
  expect(f('    at <anonymous>')).toBe('?|<anonymous>');
  // Firefox
  expect(f('addToCart@https://x.test/src/cart.js:10:5')).toBe('addToCart|/src/cart.js');
  expect(f('@https://x.test/src/cart.js:10:5')).toBe('?|/src/cart.js');
  expect(f('onClick/<@https://x.test/src/cart.js:10:5')).toBe('onClick/<|/src/cart.js');
  // Safari
  expect(f('addToCart@https://x.test/src/cart.js:10:5')).toBe('addToCart|/src/cart.js');
  expect(f('forEach@[native code]')).toBe('forEach|[native code]');
  expect(f('global code@https://x.test/src/cart.js:10:5')).toBe(''); // not a frame for the parser (name with a space): skipped, the next frames count
  // Dart / Flutter web
  expect(f('#0      main (package:app/main.dart:10:5)')).toBe('main|package:app/main.dart');
  // not frames
  for (const l of ['', '   ', 'TypeError: x is not a function', 'Error: msg@home', 'Caused by: boom', 'at']) expect(f(l), JSON.stringify(l)).toBe('');
});

it('the same bug read by Chrome, Firefox and Safari gives one frame key', () => {
  const chrome = '    at addToCart (https://x.test/assets/cart-Dk9HfQzL.js:10:5)';
  const gecko = 'addToCart@https://y.test/assets/cart-BvX3Xq2P.js:77:1';
  expect(stackFrames(chrome, 1)).toEqual(stackFrames(gecko, 1));
});

it('long and degenerate inputs: bounded work, no crash', () => {
  expect(normalizeStackFrame('at ' + 'x'.repeat(4000))).toBe('?|' + 'x'.repeat(4000));
  expect(normalizeStackFrame('at a (' + 'a/'.repeat(2000) + ')')).toBe('?|' + 'a/'.repeat(2000));
  expect(normalizeStackFrame('at ' + 'a ('.repeat(1300))).toContain('|'); // many parentheses: still a frame
  expect(stackFrames('at a (f.js:1:1)\n'.repeat(50000), 3)).toEqual(['?|f.js', '?|f.js', '?|f.js']); // stops at the 3rd frame
  expect(stackFrames('junk\n'.repeat(1000), 3)).toEqual([]);
  expect(stackFrames('\n\n\n', 3)).toEqual([]);
  expect(stackFrames('at a (f.js:1:1)', 0)).toEqual([]);
  expect(normalizeErrorMessage('https://')).toBe('https://');
  expect(normalizeErrorMessage('0x')).toBe('0x'); // not a hex address
  expect(normalizeErrorMessage('a'.repeat(500))).toBe('a'.repeat(500));
  expect(normalizeErrorMessage('Request to https://api.test/v1/users/42?token=S1 failed (HTTP 502) at 0xDEADBEEF')).toBe('Request to /v0/users/0 failed (HTTP 0) at X');
});

// The server (apps/server/src/ingest/ingest.lib.ts) fingerprints events that carry none, with its own, deliberately stricter code:
// linear-time scanning, its own caps, and readable-name rules the SDK does not have (an 8-letter PascalCase file name, `utils2024`).
// Both must still agree on the common cases, otherwise one error gets two issues (SDK fingerprint vs server fingerprint).
// The server file cannot be imported here (NestJS): its normalisation block is cut out of the source, compiled and run on a fixed corpus.
// (not `new URL(…, import.meta.url)`: the test environment replaces the global URL class)
const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = resolve(HERE, '../../../apps/server/src/ingest/ingest.lib.ts');
// Skipped while the server file does not have the block yet (the server change is in another pull request).
it.skipIf(!existsSync(SERVER) || !readFileSync(SERVER, 'utf8').includes('const isHashToken'))('debug.ts and apps/server/src/ingest/ingest.lib.ts normalise the common frames and messages the same way', () => {
  const src = readFileSync(SERVER, 'utf8');
  const block = src.slice(src.indexOf('const isHashToken'), src.indexOf('/**\n * Groups $error'));
  expect(block.length).toBeGreaterThan(1500); // the markers were found
  const mod: any = { exports: {} };
  new Function('exports', 'module', transformSync(block, { loader: 'ts', format: 'cjs' }).code)(mod.exports, mod);
  const out = mod.exports;
  expect(typeof out.normalizeStackFrame).toBe('function');

  const frames = [
    'at Ut (https://shop.example.com/assets/index-Dk9HfQzL.js:1:2345)', '    at https://x.test/assets/a.js:1:2', 'at async Promise.all (index 0)', 'at new Foo (https://x.test/a.js:1:1)',
    'at Object.<anonymous> (/srv/app/server.js:10:5)', 'at <anonymous>', 'at eval (eval at <anonymous> (https://x.test/a.js:1:1), <anonymous>:1:1)', 'at Foo.bar [as baz] (https://x.test/a.js?v=1:2:3)',
    'handler@https://x.test/a.js:10:5', '@https://x.test/a.js:10:5', 'handler/<@https://x.test/a.js:10:5', 'forEach@[native code]', 'global code@https://x.test/a.js:1:1',
    '#0      main (package:app/main.dart:10:5)', 'TypeError: x', 'Error: msg@home', '', '   ', 'at foo (https://x.test/assets/index-Dk9H-QzL.js:1:1)',
    'at foo (https://x.test/assets/jquery-3.6.0.min.js:1:1)', 'at foo (https://x.test/assets/react-18.js:1:1)', 'at foo (https://x.test/assets/app.min-Dk9HfQzL.js:1:1)',
    'at foo (https://x.test/a-b-c-d-e-f-g-h-i-j.js:1:1)', 'at foo (https://x.test/_next/static/chunks/pages/index-a1b2c3d4e5f6.js:1:1)', 'at foo (https://x.test/assets/index.0a1b2c3d4e5f.js:1:1)',
    'at foo (https://x.test/assets/vendor-aaaa1111.js?v=2#frag:1:1)', 'at foo (webpack-internal:///./src/app.js:1:1)', 'at foo (file:///C:/app/index-abcd1234.js:1:1)',
  ];
  const messages = [
    '', 'Loading chunk 12 failed (0x1F)', 'Failed to fetch https://x.test/assets/page-Dk9HfQzL.js?x=1.', 'Cannot read properties of undefined (reading \'id\') at 12', 'https://', 'ab://x', 'http://a.test/(x)',
    'Request to https://api.test/v1/users/42?token=S1 failed (HTTP 502) at 0xDEADBEEF', 'Loading CSS chunk 12 failed.\n(https://x.test/a.css)', 'x'.repeat(500),
  ];
  for (const l of frames) expect(normalizeStackFrame(l), JSON.stringify(l)).toBe(out.normalizeStackFrame(l));
  for (const m of messages) expect(normalizeErrorMessage(m), JSON.stringify(m)).toBe(out.normalizeErrorMessage(m));
  const stack = 'TypeError: x\n' + frames.slice(0, 12).map((l) => '    ' + l).join('\n');
  for (const n of [1, 2, 3, 20]) expect(stackFrames(stack, n)).toEqual(out.stackFrames(stack, n));

  // Hostile text must not stall the ingest either (the server runs this on events from anyone holding a public key).
  const t0 = performance.now();
  for (const h of ['at a' + ' '.repeat(100_000) + 'b', 'at ' + 'a ('.repeat(30_000), 'x' + '@'.repeat(100_000), 'a.'.repeat(50_000), '?'.repeat(100_000) + '\r']) {
    out.stackFrames(`E: x\n${h}`, 1);
    out.normalizeErrorMessage(h.slice(0, 500));
  }
  expect(performance.now() - t0).toBeLessThan(3000);
});
