import { describe, expect, it } from 'vitest';
import type { ConsoleEntry, NetworkEntry } from './messages.js';
import { filterConsole, filterNetwork, fmtSize, reqStart, waterfall } from './panels.js';

const req = (t: number, durationMs: number | undefined, status = 200, url = '/api/x', method = 'GET'): NetworkEntry => ({ t, durationMs, status, url, method });

describe('waterfall', () => {
  it('places each request as a bar from its start (t - duration) to its end, within the listed window', () => {
    const wf = waterfall([req(3000, 1000), req(1500, 500), req(4000, 0)]);
    expect(wf.from).toBe(1000);
    expect(wf.to).toBe(4000);
    expect(wf.rows.map((r) => r.entry.t)).toEqual([1500, 3000, 4000]); // sorted by start
    expect(wf.rows[0]).toMatchObject({ start: 1000, end: 1500, left: 0 });
    expect(wf.rows[0].width).toBeCloseTo(500 / 3000);
    expect(wf.rows[1].left).toBeCloseTo(1000 / 3000);
    expect(wf.rows[1].width).toBeCloseTo(1000 / 3000);
    // zero duration still visible and kept inside the lane
    expect(wf.rows[2].width).toBeGreaterThan(0);
    expect(wf.rows[2].left + wf.rows[2].width).toBeLessThanOrEqual(1);
  });

  it('handles empty input, a single request and unknown durations', () => {
    expect(waterfall([])).toEqual({ from: 0, to: 0, rows: [] });
    const one = waterfall([req(100, undefined)]);
    expect(one.rows[0].left).toBe(0);
    expect(one.rows[0].width).toBeGreaterThan(0);
    expect(reqStart(req(100, 500))).toBe(0); // never before the replay origin
  });

  it('handles a list longer than the engine argument limit', () => {
    const many = Array.from({ length: 300_000 }, (_, i) => req(i * 10 + 5, 5));
    const wf = waterfall(many);
    expect([wf.from, wf.to, wf.rows.length]).toEqual([0, 2_999_995, 300_000]);
  });
});

describe('filters', () => {
  const net = [req(1, 10, 200, '/api/users'), req(2, 10, 404, '/api/orders'), req(3, 10, 0, '/cdn/app.js', 'POST')];
  it('filters requests by text (method, url, status) and by error', () => {
    expect(filterNetwork(net, { text: 'ORDERS', errorsOnly: false }).map((n) => n.t)).toEqual([2]);
    expect(filterNetwork(net, { text: '', errorsOnly: true }).map((n) => n.t)).toEqual([2, 3]);
    expect(filterNetwork(net, { text: 'post', errorsOnly: true }).map((n) => n.t)).toEqual([3]);
    expect(filterNetwork(net, { text: '404', errorsOnly: false }).map((n) => n.t)).toEqual([2]);
  });

  it('filters console entries by level and text', () => {
    const con: ConsoleEntry[] = [{ t: 1, level: 'log', text: 'hello' }, { t: 2, level: 'error', text: 'Boom' }, { t: 3, level: 'warn', text: 'boom soon' }];
    expect(filterConsole(con, { text: '', levels: new Set(['error', 'warn']) }).map((c) => c.t)).toEqual([2, 3]);
    expect(filterConsole(con, { text: 'boom', levels: new Set(['error', 'log']) }).map((c) => c.t)).toEqual([2]);
    expect(filterConsole(con, { text: '', levels: new Set() })).toEqual([]);
  });
});

it('formats sizes', () => {
  expect(fmtSize(undefined)).toBe('');
  expect(fmtSize(512)).toBe('512 B');
  expect(fmtSize(2048)).toBe('2.0 kB');
  expect(fmtSize(3 * 1024 * 1024)).toBe('3.0 MB');
});
