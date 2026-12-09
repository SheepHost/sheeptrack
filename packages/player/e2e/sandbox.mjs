// Manual check (needs Chromium via Playwright, not a repo dependency; `pnpm build` first):
//   PLAYWRIGHT_DIR=/path/with/node_modules node e2e/sandbox.mjs [out-dir-for-screenshots]
// Embeds the built player in a host page exactly like the dashboard and checks, in real Chrome, that
//  A) same origin + sandbox="allow-scripts" is safe but cannot render (rrweb's inner iframe is cross-origin),
//  B) a distinct player origin + "allow-scripts allow-same-origin" renders, and the player still cannot read host cookies/DOM
//     nor run recorded scripts (SEC-07), and canvas frames are painted while the inner iframe stays allow-same-origin only.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { deflateSync, crc32 } from 'node:zlib';
import { join, extname } from 'node:path';
import assert from 'node:assert/strict';
const { chromium } = createRequire(join(process.env.PLAYWRIGHT_DIR ?? '.', '/'))('playwright');
const dist = new URL('../dist/', import.meta.url).pathname, out = process.argv[2];
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' http: https:; img-src * data: blob:; font-src * data:; base-uri 'none'; form-action 'none'; frame-src 'self'";
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

const node = (id, tagName, attributes, childNodes = []) => ({ type: 2, id, tagName, attributes, childNodes });
const text = (id, textContent) => ({ type: 3, id, textContent });
// Solid-colour 40x20 PNG (canvas replay check: snapshot red, then a green frame drawn by CanvasPainter).
function png([r, g, b]) {
  const chunk = (type, data) => { const len = Buffer.alloc(4), crc = Buffer.alloc(4); len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data]))); return Buffer.concat([len, Buffer.from(type), data, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(40, 0); ihdr.writeUInt32BE(20, 4); ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.concat(Array.from({ length: 20 }, () => Buffer.from([0, ...Array.from({ length: 40 }, () => [r, g, b]).flat()])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]).toString('base64');
}
const canvasFrame = (id, base64) => ({ source: 9, id, type: 0, commands: [{ property: 'clearRect', args: [0, 0, 40, 20] },
  { property: 'drawImage', args: [{ rr_type: 'ImageBitmap', args: [{ rr_type: 'Blob', type: 'image/png', data: [{ rr_type: 'ArrayBuffer', base64 }] }] }, 0, 0] }] });
const ts = Date.now();
const chunk = { first_ts: ts, last_ts: ts + 2000, events: [
  { type: 4, data: { href: 'http://x', width: 800, height: 600 }, timestamp: ts },
  { type: 2, timestamp: ts + 1, data: { initialOffset: { top: 0, left: 0 }, node: { type: 0, id: 1, childNodes: [node(2, 'html', {}, [node(3, 'head', {}, [node(4, 'script', {}, [text(5, 'parent.postMessage("PWNED-script","*")')])]),
    node(6, 'body', { style: 'font:32px sans-serif' }, [node(7, 'h1', {}, [text(8, 'RECORDED PAGE')]), node(9, 'img', { src: 'x:x', onerror: 'parent.postMessage("PWNED-onerror","*")' }),
    node(10, 'canvas', { id: 'c', width: '40', height: '20', rr_dataURL: `data:image/png;base64,${png([255, 0, 0])}` }),
    node(11, 'canvas', { id: 'svg', width: '40', height: '20', rr_dataURL: `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="parent.postMessage(\'PWNED-svg\',\'*\')"/>').toString('base64')}` })])])] } } },
  { type: 3, timestamp: ts + 1000, data: canvasFrame(10, png([0, 255, 0])) },
  { type: 3, timestamp: ts + 2000, data: { source: 5, id: 7, text: 'x' } },
] };

const serve = (cors) => new Promise((ok) => { const s = createServer((q, r) => {
  const p = q.url.split('?')[0];
  // nosemgrep: javascript.express.security.injection.raw-html-format.raw-html-format -- e2e test server bound to 127.0.0.1; interpolated values come from the test itself
  if (p === '/host') { r.setHeader('Set-Cookie', 'st_session=SECRET; Path=/'); r.setHeader('content-type', 'text/html'); return r.end(`<iframe id=f style="width:900px;height:500px" src="${new URL('/index.html', cors ?? `http://${q.headers.host}`)}" sandbox="${new URL(q.url, 'http://x').searchParams.get('sb')}"></iframe>
<script>window.pwn=[];addEventListener('message',e=>{if(typeof e.data==='string')pwn.push(e.data)})</script>`); }
  try { r.setHeader('Content-Security-Policy', CSP); r.setHeader('content-type', types[extname(p)] ?? 'text/plain'); r.end(readFileSync(join(dist, p === '/' ? 'index.html' : p))); } catch { r.statusCode = 404; r.end(); }
}).listen(0, '127.0.0.1', () => ok(s)); });

const browser = await chromium.launch();
async function run(name, hostUrl, expectRender) {
  const page = await browser.newPage({ viewport: { width: 920, height: 520 } });
  await page.goto(hostUrl);
  const frame = await (await page.waitForSelector('#f')).contentFrame();
  await frame.waitForSelector('#stage');
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- e2e only, opaque-origin iframe, no secret
  await page.evaluate(() => { const f = document.getElementById('f'); const send = (m) => f.contentWindow.postMessage(m, '*'); addEventListener('message', (e) => { if (e.data?.type === 'ready') { send({ type: 'load', mode: 'dom', meta: { totalChunks: 1 } }); } else if (e.data?.type === 'needChunk') send({ type: 'chunk', seq: 0, data: window.__chunk }); }); });
  await page.evaluate((c) => { window.__chunk = c; }, chunk);
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- e2e only, opaque-origin iframe, no secret
  await page.evaluate(() => document.getElementById('f').contentWindow.postMessage({ type: 'load', mode: 'dom', meta: { totalChunks: 1 } }, '*'));
  await page.waitForTimeout(1500);
  // nosemgrep: javascript.browser.security.wildcard-postmessage-configuration.wildcard-postmessage-configuration -- e2e only, opaque-origin iframe, no secret
  await page.evaluate(() => document.getElementById('f').contentWindow.postMessage({ type: 'seek', ms: 1500 }, '*')); // past the canvas frame
  // Render expected: wait (bounded) for CanvasPainter to decode and draw the green frame instead of a fixed delay.
  if (expectRender) await frame.waitForFunction(() => { const c = document.querySelector('iframe')?.contentDocument?.getElementById('c'); const p = c?.getContext('2d').getImageData(5, 5, 1, 1).data; return !!p && p[0] === 0 && p[1] === 255; }, null, { timeout: 10_000 }).catch(() => {});
  else await page.waitForTimeout(1000);
  const rendered = await frame.evaluate(() => document.querySelector('iframe')?.contentDocument?.body?.textContent ?? null).catch(() => null);
  // Canvas: CanvasPainter drew the latest validated frame (green) on the inner canvas, from the player realm.
  const pixel = await frame.evaluate(() => { const c = document.querySelector('iframe')?.contentDocument?.getElementById('c'); return c ? [...c.getContext('2d').getImageData(5, 5, 1, 1).data] : null; }).catch(() => null);
  const innerSandbox = await frame.evaluate(() => document.querySelector('iframe')?.getAttribute('sandbox')).catch(() => null);
  const leaks = await frame.evaluate(() => { let dom = 'blocked'; try { dom = parent.document.cookie; } catch { /* blocked: expected */ } return { dom, cookie: document.cookie }; }).catch(() => null);
  const pwn = await page.evaluate(() => window.pwn);
  if (out) await page.screenshot({ path: join(out, `${name}.png`) });
  console.log(name, { rendered: rendered?.includes('RECORDED PAGE') ?? false, leaks, pwn, pixel, innerSandbox });
  if (expectRender) { assert.deepEqual(pixel, [0, 255, 0, 255], `${name}: canvas frame`); assert.equal(innerSandbox, 'allow-same-origin'); }
  assert.equal(rendered?.includes('RECORDED PAGE') ?? false, expectRender, `${name}: render`);
  if (leaks) { assert.equal(leaks.dom, 'blocked'); assert.ok(!leaks.cookie.includes('SECRET')); }
  assert.deepEqual(pwn, []);
  await page.close();
}
const hostSrv = await serve(), playerSrv = await serve();
const hp = hostSrv.address().port, pp = playerSrv.address().port;
await run('A-same-origin-allow-scripts', `http://127.0.0.1:${hp}/host?sb=allow-scripts`, false);
// B: dashboard on localhost, player on 127.0.0.1 (other origin and other cookie jar), as with PLAYER_ORIGIN.
const hostB = await serve(`http://127.0.0.1:${pp}`);
await run('B-distinct-origin', `http://localhost:${hostB.address().port}/host?sb=allow-scripts%20allow-same-origin`, true);
await browser.close(); hostSrv.close(); playerSrv.close(); hostB.close();
console.log('OK');
