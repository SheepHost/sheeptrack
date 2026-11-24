import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UsageService } from './usage.service.js';

const ORG = '00000000-0000-4000-8000-0000000000a1';

/** UsageService over an in-memory org_usage table; `gate` holds reads, `failUpserts` makes the next upserts throw. */
class Fixture extends UsageService {
  db = new Map<string, number>();
  reads = 0;
  gate: Promise<void> | null = null;
  failUpserts = 0;
  clock = new Date('2026-11-10T00:00:00Z');
  constructor() {
    const self: { f?: Fixture } = {};
    const tx = {
      orgUsage: {
        findUnique: async ({ where: { organizationId_period_metric: w } }: { where: { organizationId_period_metric: { organizationId: string; period: string; metric: string } } }) => {
          self.f!.reads++;
          const value = self.f!.db.get(`${w.organizationId}|${w.period}|${w.metric}`); // snapshot taken before the gate: a stale read
          if (self.f!.gate) await self.f!.gate;
          return value === undefined ? null : { value: BigInt(value) };
        },
        upsert: async ({ where: { organizationId_period_metric: w }, update, create }: { where: { organizationId_period_metric: { organizationId: string; period: string; metric: string } }; update: { value: { increment: number } }; create: { value: number } }) => {
          if (self.f!.failUpserts > 0) { self.f!.failUpserts--; throw new Error('db down'); }
          const k = `${w.organizationId}|${w.period}|${w.metric}`;
          const next = self.f!.db.has(k) ? self.f!.db.get(k)! + update.value.increment : create.value;
          self.f!.db.set(k, next);
          return { value: BigInt(next) };
        },
      },
    };
    super({ withOrg: async (_org: string, fn: (t: unknown) => unknown) => fn(tx) } as never);
    self.f = this;
    this.now = () => this.clock;
  }
  get storedKeys() { return [...(this as unknown as { stored: Map<string, number> }).stored.keys()]; }
}

test('usage: pending counts are visible at once, then identical once flushed', async () => {
  const u = new Fixture();
  u.add(ORG, 'events', 3);
  u.add(ORG, 'events', 0); // ignored
  u.add(ORG, 'events', -4); // ignored
  assert.equal(await u.current(ORG, 'events'), 3);
  await u.flush();
  assert.equal(u.db.get(`${ORG}|2026-11|events`), 3);
  assert.equal(await u.current(ORG, 'events'), 3);
  u.add(ORG, 'events', 2);
  assert.equal(await u.current(ORG, 'events'), 5);
  await u.flush();
  assert.equal(await u.current(ORG, 'events'), 5);
  assert.equal(await u.current(ORG, 'replay_bytes'), 0, 'untouched metric');
});

test('usage: a read that started before a flush cannot overwrite the flushed value (no undercount)', async () => {
  const u = new Fixture();
  let release!: () => void;
  u.gate = new Promise((r) => { release = r; });
  const read = u.current(ORG, 'events'); // takes its snapshot of the table (0) and waits at the gate
  await new Promise((r) => setImmediate(r));
  u.add(ORG, 'events', 5);
  const flush = u.flush(); // pending -> inflight; the upsert queues behind the read of the same key
  u.gate = null;
  release();
  assert.equal(await read, 5, 'stale 0 from the database + the 5 being flushed');
  await flush;
  assert.equal(u.db.get(`${ORG}|2026-11|events`), 5);
  assert.equal(await u.current(ORG, 'events'), 5, 'stored value comes from the flush, not from the stale read');
  assert.equal(u.reads, 1);
});

test('usage: counts of a batch being upserted stay visible, also for keys later in the batch', async () => {
  const u = new Fixture();
  u.add(ORG, 'events', 1);
  u.add(ORG, 'replay_sessions', 2);
  const flush = u.flush();
  assert.equal(await u.current(ORG, 'replay_sessions'), 2, 'in the batch, not yet upserted');
  await flush;
  assert.equal(await u.current(ORG, 'replay_sessions'), 2);
});

test('usage: concurrent reads of a cold key hit the database once', async () => {
  const u = new Fixture();
  u.db.set(`${ORG}|2026-11|events`, 40);
  const all = await Promise.all(Array.from({ length: 10 }, () => u.current(ORG, 'events')));
  assert.deepEqual(all, Array(10).fill(40));
  assert.equal(u.reads, 1);
});

test('usage: a failed flush keeps the counts and retries them once, without double counting', async () => {
  const u = new Fixture();
  u.add(ORG, 'events', 4);
  u.failUpserts = 1;
  await u.flush();
  assert.equal(u.db.has(`${ORG}|2026-11|events`), false);
  assert.equal(await u.current(ORG, 'events'), 4);
  u.add(ORG, 'events', 1);
  await u.flush();
  assert.equal(u.db.get(`${ORG}|2026-11|events`), 5);
  assert.equal(await u.current(ORG, 'events'), 5);
});

test('usage: past periods leave memory, the new month starts from the database', async () => {
  const u = new Fixture();
  u.add(ORG, 'events', 7);
  await u.flush();
  assert.deepEqual(u.storedKeys, [`${ORG}|2026-11|events`]);

  u.clock = new Date('2026-12-01T00:00:00Z');
  u.add(ORG, 'events', 1);
  await u.flush();
  assert.deepEqual(u.storedKeys, [`${ORG}|2026-12|events`], 'November purged, December kept');
  assert.equal(await u.current(ORG, 'events'), 1);
  assert.equal(u.db.get(`${ORG}|2026-11|events`), 7, 'history stays in the database');
});

test('usage: a count added just before midnight and flushed after it is persisted but not cached', async () => {
  const u = new Fixture();
  u.clock = new Date('2026-11-30T23:59:59Z');
  u.add(ORG, 'events', 2);
  u.clock = new Date('2026-12-01T00:00:01Z');
  await u.flush();
  assert.equal(u.db.get(`${ORG}|2026-11|events`), 2);
  assert.deepEqual(u.storedKeys, []);
  assert.equal(await u.current(ORG, 'events'), 0);
});

test('usage: the stored map does not grow with the months', async () => {
  const u = new Fixture();
  for (let m = 1; m <= 12; m++) {
    u.clock = new Date(Date.UTC(2026, m - 1, 15));
    u.add(ORG, 'events', 1);
    await u.flush();
    assert.equal(u.storedKeys.length, 1);
  }
});

test('usage: during a flush a count is never seen twice (stored and inflight at once), sampled on every microtask', async () => {
  const u = new Fixture();
  u.db.set(`${ORG}|2026-11|events`, 10);
  assert.equal(await u.current(ORG, 'events'), 10); // warm: `stored` is set
  u.add(ORG, 'events', 5);
  let done = false;
  const flush = u.flush().then(() => { done = true; });
  const seen: number[] = [];
  for (let i = 0; i < 200 && !done; i++) {
    seen.push(await u.current(ORG, 'events')); // each call reads the counters synchronously when it starts
    await Promise.resolve();
  }
  await flush;
  seen.push(await u.current(ORG, 'events'));
  assert.ok(seen.length > 3, 'the flush was observed while it ran');
  assert.deepEqual([...new Set(seen)], [15], `counts seen during the flush: ${[...new Set(seen)]}`);
});
