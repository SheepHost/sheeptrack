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
  expect(crossOriginIframes(cfg({ iframe_parent_origins: ['https://shop.example'] }), framed(null, 'https://shop.example/cart'))).toBe(true); // Firefox: referrer
  expect(crossOriginIframes(cfg({ iframe_parent_origins: ['https://shop.example'] }), framed(null, ''))).toBe(false); // no-referrer
});
