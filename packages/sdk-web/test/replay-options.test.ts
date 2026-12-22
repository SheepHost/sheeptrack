// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { baseCfg } from './helpers.js';

const record = vi.hoisted(() => Object.assign(vi.fn(), { takeFullSnapshot: vi.fn() }));
vi.mock('rrweb', () => ({ record }));
const { start } = await import('../src/replay.js');

const ctx = (replay: Record<string, unknown> = {}) => ({
  cfg: { ...baseCfg().replay, ...replay }, dropParams: [], sessionId: () => 's1', distinctId: () => 'a', consent: () => ({ categories: { replay: true } }),
  nextSeq: () => 0, post: async () => 202, beacon: () => true,
});
const opts = (i = 0) => record.mock.calls[i][0];
beforeEach(() => { record.mockReset(); record.mockReturnValue(() => {}); });

it('records no canvas and no cross-origin iframe by default', () => {
  start(ctx());
  expect(opts()).toMatchObject({ recordCanvas: false, recordCrossOriginIframes: false, dataURLOptions: {} });
  expect(opts().sampling).not.toHaveProperty('canvas');
});

it('replay.canvas: low-fps WebP frames, block selector still applied', () => {
  start(ctx({ canvas: true, mask: { all_inputs: true, block_selector: '.secret-chart', ignore_url_params: [] } }));
  expect(opts()).toMatchObject({ recordCanvas: true, sampling: { canvas: 2 }, dataURLOptions: { type: 'image/webp', quality: 0.4 } });
  expect(opts().sampling.canvas).toBeGreaterThanOrEqual(2);
  expect(opts().sampling.canvas).toBeLessThanOrEqual(4);
  expect(opts().blockSelector).toBe('[data-pt-block],.secret-chart');
});

it('an invalid part of the project selectors is left out; ours and the valid parts stay', () => {
  const run = (sel: string) => { record.mockClear(); start(ctx({ mask: { all_inputs: true, block_selector: sel, text_selector: sel, ignore_url_params: [] } })); return [opts().blockSelector, opts().maskTextSelector.replace(/^.*?=false\]\),?/, '')]; };
  expect(run('.a[')).toEqual(['[data-pt-block]', '']);
  expect(run('.a, , .b{, :is(.c, .d)')).toEqual(['[data-pt-block],.a, :is(.c, .d)', '.a, :is(.c, .d)']);
  expect(run(':is(.a, .b), [x="1,2"]')).toEqual(['[data-pt-block],:is(.a, .b), [x="1,2"]', ':is(.a, .b), [x="1,2"]']);
  expect(run('')).toEqual(['[data-pt-block]', '']);
});

it('replay.canvas: retries without canvas when record() fails to start (CSP refusing the worker)', () => {
  record.mockReturnValueOnce(undefined);
  start(ctx({ canvas: true }));
  expect(record).toHaveBeenCalledTimes(2);
  expect(opts(1)).toMatchObject({ recordCanvas: false, dataURLOptions: {} });
});

it('replay.cross_origin_iframes enables rrweb recordCrossOriginIframes', () => {
  start(ctx({ cross_origin_iframes: true }));
  expect(opts().recordCrossOriginIframes).toBe(true);
});

it('a framed page only hands its events to an allowed parent origin (rrweb posts them with targetOrigin "*")', async () => {
  const { crossOriginIframes } = await import('../src/replay.js');
  const cfg = (o: Record<string, unknown>) => ({ ...baseCfg().replay, cross_origin_iframes: true, ...o });
  const framed = (ancestor: string | null, referrer = '') => ({ parent: {}, location: { ancestorOrigins: ancestor === null ? undefined : Object.assign([ancestor].filter(Boolean), {}) }, document: { referrer } }) as unknown as Window;
  const top = { location: {}, document: {} } as { parent?: unknown }; top.parent = top;
  expect(crossOriginIframes(cfg({}), top as unknown as Window)).toBe(true);
  expect(crossOriginIframes(cfg({ cross_origin_iframes: false }), top as unknown as Window)).toBe(false);
  expect(crossOriginIframes(cfg({}), framed('https://shop.example'))).toBe(false); // no allow-list: records itself
  expect(crossOriginIframes(cfg({ iframe_parent_origins: ['https://shop.example'] }), framed('https://shop.example'))).toBe(true);
  expect(crossOriginIframes(cfg({ iframe_parent_origins: ['https://shop.example'] }), framed('https://evil.example', 'https://shop.example/'))).toBe(false);
  // Firefox (no ancestorOrigins): the referrer is the page that started the navigation, not proof of the parent: record separately
  expect(crossOriginIframes(cfg({ iframe_parent_origins: ['https://shop.example'] }), framed(null, 'https://shop.example/cart'))).toBe(false);
  expect(crossOriginIframes(cfg({ iframe_parent_origins: ['https://shop.example'] }), framed(null, ''))).toBe(false); // no-referrer
});

it('replay.canvas: retries without canvas when record() throws (rrweb builds the canvas worker outside its try)', () => {
  record.mockImplementationOnce(() => { throw new DOMException('worker refused by CSP', 'SecurityError'); });
  start(ctx({ canvas: true }));
  expect(record).toHaveBeenCalledTimes(2);
  expect(opts(1)).toMatchObject({ recordCanvas: false, dataURLOptions: {} });
});

it('scrubs through an rrweb event processor, so a framed page cleans what rrweb posts to the parent too', () => {
  start({ ...ctx({ cross_origin_iframes: true }), dropParams: ['token'] });
  const proc = opts().plugins[0].eventProcessor;
  const meta = proc({ type: 4, timestamp: 1, data: { href: 'https://shop.example/a?token=S3CRET&q=1#x', width: 1, height: 1 } });
  expect(meta.data.href).toBe('https://shop.example/a?q=1');
  const snap = proc({ type: 2, timestamp: 1, data: { node: { type: 2, tagName: 'input', attributes: { value: 'hunter2' }, childNodes: [] } } });
  expect(snap.data.node.attributes.value).not.toContain('hunter2');
});

it('ignores events reaching the emit of a stopped recorder (paused, then resumed)', async () => {
  const bodies: (string | Blob)[] = [];
  const h = start({ ...ctx(), post: async (_s: string, _n: number, b: string | Blob) => { bodies.push(b); return 202; } });
  const oldEmit = opts(0).emit;
  oldEmit({ type: 3, timestamp: 1, data: { source: 2, marker: 'before' } });
  h.pause();
  oldEmit({ type: 3, timestamp: 2, data: { source: 2, marker: 'paused' } }); // rrweb's iframe listener outlives stop()
  h.resume();
  oldEmit({ type: 3, timestamp: 3, data: { source: 2, marker: 'old' } });
  opts(1).emit({ type: 3, timestamp: 4, data: { source: 2, marker: 'new' } });
  h.pause();
  await new Promise((r) => setTimeout(r, 20));
  const all = (await Promise.all(bodies.map((b) => (typeof b === 'string' ? b : b.text())))).join('');
  expect(all).toContain('before');
  expect(all).toContain('new');
  expect(all).not.toContain('paused');
  expect(all).not.toContain('"old"');
});

it('gzip failure: the chunk goes out as a plain-text Blob; a rejected post does not block the queue', async () => {
  vi.stubGlobal('CompressionStream', class { constructor() { throw new Error('no gzip'); } });
  const bodies: (string | Blob)[] = [];
  let fail = true;
  const h = start({ ...ctx(), post: async (_s: string, _n: number, b: string | Blob) => { if (fail) { fail = false; throw new Error('boom'); } bodies.push(b); return 202; } });
  opts().emit({ type: 3, timestamp: 1, data: { source: 2, marker: 'one' } });
  h.pause(); // flush: the post rejects
  await new Promise((r) => setTimeout(r, 20));
  h.resume();
  opts(1).emit({ type: 3, timestamp: 2, data: { source: 2, marker: 'two' } });
  h.pause(); // the queue still drains
  await new Promise((r) => setTimeout(r, 20));
  vi.unstubAllGlobals();
  expect(bodies.length).toBe(2);
  for (const b of bodies) {
    expect(b).toBeInstanceOf(Blob);
    expect((b as Blob).type).toBe('text/plain');
    expect(JSON.parse(await (b as Blob).text()).events.length).toBe(1);
  }
});

it('a chunk dropped because the queue is full does not use up a sequence number (no hole for the player), and a full snapshot follows it', async () => {
  let seq = 0, offline = true;
  const delivered: number[] = [];
  const h = start({ ...ctx(), nextSeq: () => seq++, post: async (_s: string, n: number) => { if (offline) return 0; delivered.push(n); return 202; }, beacon: () => false });
  for (let i = 0; i < 26; i++) { opts().emit({ type: 3, timestamp: i + 1, data: { source: 2, marker: i } }); h.beacon(); } // 26 chunks cut, 20 fit
  expect(seq).toBe(20); // the 6 dropped ones took no number
  await new Promise((r) => setTimeout(r, 5));
  expect(record.takeFullSnapshot).not.toHaveBeenCalled(); // not once per dropped chunk: the queue is still full, the snapshot would be dropped too
  offline = false;
  h.pause(); // flush: the queue drains
  await new Promise((r) => setTimeout(r, 20));
  h.resume();
  opts(1).emit({ type: 3, timestamp: 100, data: { source: 2, marker: 'later' } });
  h.pause();
  for (let i = 0; i < 50 && delivered.length < 21; i++) await new Promise((r) => setTimeout(r, 10));
  expect(delivered).toEqual([...Array(21).keys()]); // 0..20, contiguous
  expect(record.takeFullSnapshot).toHaveBeenCalledTimes(1); // once there was room again: what the dropped chunks held is gone, the player continues from a snapshot
});

it('no full snapshot is requested after the recorder is stopped', async () => {
  let offline = true;
  const h = start({ ...ctx(), post: async () => (offline ? 0 : 202), beacon: () => false });
  for (let i = 0; i < 21; i++) { opts().emit({ type: 3, timestamp: i + 1, data: { source: 2, marker: i } }); h.beacon(); } // the 21st is dropped
  offline = false;
  h.pause(); // drains the queue
  await new Promise((r) => setTimeout(r, 30));
  h.resume();
  opts(1).emit({ type: 3, timestamp: 99, data: { source: 2, marker: 'x' } });
  h.beacon(); // accepted: the snapshot is scheduled...
  h.stop(); // ...and the recorder stops before the timer fires
  await new Promise((r) => setTimeout(r, 5));
  expect(record.takeFullSnapshot).not.toHaveBeenCalled();
});

it('masks every form field by default; with all_inputs off only the non-text types are shown, and page text is masked only on request', () => {
  start(ctx());
  expect(opts()).toMatchObject({ maskAllInputs: true });
  expect(opts().maskTextSelector).toBe('[data-pt-mask],option,[contenteditable]:not([contenteditable=false])');
  start(ctx({ mask: { all_inputs: false, block_selector: '', ignore_url_params: [] } }));
  const o = opts(1);
  expect(o.maskAllInputs).toBe(false);
  for (const t of ['password', 'email', 'tel', 'text', 'search', 'url', 'number', 'textarea', 'select']) expect(o.maskInputOptions[t]).toBe(true);
  expect(o.maskInputOptions.checkbox).toBeUndefined();
  expect(o.blockSelector).toBe('[data-pt-block]');
});
