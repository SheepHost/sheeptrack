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
