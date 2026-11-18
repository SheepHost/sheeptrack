import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { restoreHistory, useTimers, baseCfg, load, mockFetch, tick, until } from './helpers.js';

beforeEach(() => { restoreHistory(); useTimers(); localStorage.clear(); history.replaceState(null, '', '/'); });
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const opts = { host: 'https://st.test', autocapture: false, errors: false, network: false, vitals: false, console: false as const, pageviews: false };

describe('batching', () => {
  it('flushes at 20 events, otherwise after 5 s', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    for (let i = 0; i < 19; i++) sdk.track('e' + i);
    await tick(10);
    expect(be.events()).toHaveLength(0);
    sdk.track('e19');
    await tick(10);
    await until(() => be.events().length > 0); // the batch is gzipped first (real I/O)
    expect(be.events()).toHaveLength(1);
    expect(be.events()[0].body.batch).toHaveLength(20);
    sdk.track('late');
    await tick(5000);
    await until(() => be.events().length > 1);
    expect(be.events()).toHaveLength(2);
    expect(be.events()[1].body.batch[0].event).toBe('late');
  });

  it('leaves the environment to the project default unless init sets it', async () => {
    const be = mockFetch(baseCfg());
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('a');
    await tick(5000);
    await until(() => be.events().length > 0); // the batch is gzipped first (real I/O)
    expect(be.events()).toHaveLength(1);
    expect(be.events()[0].body.batch[0]).not.toHaveProperty('environment');
  });

  it('adds UUIDv7 ids, sanitised url, utm and SPA pageviews', async () => {
    const be = mockFetch(baseCfg());
    history.replaceState(null, '', '/a?utm_source=nl&token=SECRET&x=1');
    const sdk = await load();
    sdk.init('pk', { ...opts, pageviews: true });
    await tick(10);
    history.pushState(null, '', '/b');
    await tick(5000);
    const evs = be.events().flatMap((c) => c.body.batch);
    expect(evs.map((e: any) => e.event)).toEqual(['$pageview', '$pageview']);
    expect(evs[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(evs[0].props.url).toBe('http://localhost:3000/a?utm_source=nl&x=1');
    expect(evs[0].props.utm_source).toBe('nl');
    expect(evs[1].props.referrer).toContain('/a');
    expect(evs[0].distinct_id).toMatch(/^anon_/);
  });
});

describe('retry', () => {
  it('keeps events on 5xx and resends the same ids with backoff; drops on 4xx', async () => {
    let status = 500;
    const be = mockFetch(baseCfg(), { status: () => status });
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(5000);
    expect(be.events()).toHaveLength(1);
    status = 202;
    await tick(2000); // first backoff <= 1 s
    expect(be.events()).toHaveLength(2);
    expect(be.events()[1].body.batch[0].id).toBe(be.events()[0].body.batch[0].id);

    status = 400;
    sdk.track('y');
    await tick(5000);
    await tick(60_000);
    expect(be.events()).toHaveLength(3); // 4xx never retried
  });
});

describe('sampling', () => {
  it('drops everything for a session outside the sample', async () => {
    const be = mockFetch(baseCfg({ sampling: { events: 1, sessions: 0 } }));
    const sdk = await load();
    sdk.init('pk', opts);
    await tick(10);
    sdk.track('x');
    await tick(6000);
    expect(be.events()).toHaveLength(0);
  });
});
