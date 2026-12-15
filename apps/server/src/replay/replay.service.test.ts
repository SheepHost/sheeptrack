import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { PrismaService } from '../core/prisma.service.js';
import type { S3Service } from '../core/s3.service.js';
import type { EntitlementsService } from '../billing/entitlements.service.js';
import { validationErrors } from '../analytics/analytics.service.js';
import { SessionsQuery } from './dto.js';
import type { ProjectNow } from './replay-status.lib.js';
import { chunkForClient, LIST_STATEMENT_TIMEOUT_MS, MAX_TIMELINE_EVENTS, ReplayService } from './replay.service.js';

const NO_ENT = {} as EntitlementsService;
const json = Buffer.from('{"distinct_id":"u1","events":[]}');
const service = (blob: Buffer) => new ReplayService(
  { withOrg: (_org: string, fn: (tx: unknown) => unknown) => fn({ replayChunk: { findUnique: async () => ({ s3Key: 'k' }) } }) } as unknown as PrismaService,
  { get: async () => blob } as unknown as S3Service,
  NO_ENT,
);

test('chunkGzip returns valid gzip whether the store hands back the gzip blob or an already inflated one (RustFS)', async () => {
  for (const blob of [gzipSync(json), json]) {
    const gz = await service(blob).chunkGzip('o', 'p', 's', 0);
    assert.deepEqual(gunzipSync(gz), json);
  }
});

test('chunkBlob reports whether the stored bytes are gzip and returns them untouched', async () => {
  const gz = gzipSync(json);
  const a = await service(gz).chunkBlob('o', 'p', 's', 0);
  assert.equal(a.gzipped, true);
  assert.equal(a.data, gz);
  assert.equal((await service(json).chunkBlob('o', 'p', 's', 0)).gzipped, false);
});

test('chunkForClient passes stored gzip through for a gzip client and only converts when the shapes differ', async () => {
  const gz = gzipSync(json);
  const same = { data: gz, gzipped: true };
  assert.equal(await chunkForClient(same, true), same);
  const plain = await chunkForClient(same, false);
  assert.equal(plain.gzipped, false);
  assert.deepEqual(plain.data, json);
  const inflated = await chunkForClient({ data: json, gzipped: false }, true);
  assert.equal(inflated.gzipped, true);
  assert.deepEqual(gunzipSync(inflated.data), json);
  assert.deepEqual((await chunkForClient({ data: Buffer.alloc(0), gzipped: false }, false)).data, Buffer.alloc(0));
});

test('list: a numeric cursor above the int range is an Invalid cursor, not a database error', async () => {
  let queried = false;
  const svc = new ReplayService({ withOrg: async () => { queried = true; return []; } } as unknown as PrismaService, {} as S3Service, NO_ENT);
  const cursor = (v: string) => Buffer.from(JSON.stringify([v, 's1'])).toString('base64url');
  await assert.rejects(svc.list('o', 'p', { sort: 'frustrationScore', cursor: cursor('9999999999') }), /Invalid cursor/);
  assert.equal(queried, false);
  await svc.list('o', 'p', { sort: 'frustrationScore', cursor: cursor('2147483647') });
  assert.equal(queried, true);
});

// ---- detail: long sessions keep their end ----

const SESSION = { id: 's1', distinct_id: 'u1', environment: 'prod', started_at: new Date(0), ended_at: new Date(10_000_000), duration_ms: 10_000_000, entry_url: null, platform: 'web', os: null, app_version: null, country: null,
  error_count: 0, has_replay: true, bytes: 0n, rage_clicks: 0, dead_clicks: 0, error_clicks: 0, frustration_score: 0 };
/**
 * `total` events e0..e(total-1), one per second; the fake database answers the four kinds of query of detail() and records the LIMIT of each read.
 * `afterCount` runs right after the count is answered: it mutates the table the way a concurrent writer would between the reads.
 */
type FakeChunk = { seq: number; first_ts: Date; last_ts: Date; has_full_snapshot: boolean };
const NOW_PROJECT: ProjectNow = { replayEnabled: true, sampleRate: 1, triggers: false, banner: true, quotaFull: false, mobile: false };
function detailService(total: number, afterCount?: (all: { id: string; ts: Date; name: string; distinct_id: string; props: object }[]) => void,
  opts: { session?: Record<string, unknown>; chunks?: FakeChunk[]; project?: ProjectNow } = {}) {
  const all = Array.from({ length: total }, (_, i) => ({ id: `e${i}`, ts: new Date(i * 1000), name: 'x', distinct_id: 'u1', props: {} }));
  const reads: { kind: 'count' | 'head' | 'tail'; limit?: number }[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const q = strings.join('?');
      const limit = Number(values[values.length - 1]);
      if (q.includes('FROM sessions')) return [{ ...SESSION, ...opts.session }];
      if (q.includes('FROM replay_chunks')) return opts.chunks ?? [];
      if (q.includes('count(*)')) {
        reads.push({ kind: 'count' });
        const n = all.length;
        afterCount?.(all);
        return [{ n }];
      }
      if (q.includes('ORDER BY ts DESC')) { reads.push({ kind: 'tail', limit }); return [...all].reverse().slice(0, limit); }
      reads.push({ kind: 'head', limit });
      return all.slice(0, limit);
    },
  };
  const svc = new ReplayService({ withOrg: (_o: string, fn: (t: unknown) => unknown) => fn(tx) } as unknown as PrismaService, {} as S3Service, NO_ENT);
  let projectReads = 0;
  (svc as unknown as { projectNow: () => Promise<ProjectNow> }).projectNow = async () => { projectReads++; return opts.project ?? NOW_PROJECT; };
  return { svc, reads, projectReads: () => projectReads };
}

test('detail: a session within the limit is returned whole', async () => {
  for (const total of [0, 1, MAX_TIMELINE_EVENTS]) {
    const { svc } = detailService(total);
    const d = await svc.detail('o', 'p', 's1');
    assert.equal(d.events.length, total);
    assert.deepEqual([d.truncated, d.totalEvents, d.omitted], [false, total, null], `${total} events`);
  }
});

test('detail: past the limit the first and the last events are kept, in order, and the cut is reported', async () => {
  for (const total of [MAX_TIMELINE_EVENTS + 1, MAX_TIMELINE_EVENTS + 1000, 100_000]) {
    const { svc } = detailService(total);
    const d = await svc.detail('o', 'p', 's1');
    assert.equal(d.events.length, MAX_TIMELINE_EVENTS, `${total} events`);
    assert.equal(d.events[0].id, 'e0');
    assert.equal(d.events[d.events.length - 1].id, `e${total - 1}`, 'the end of the session is there');
    const ts = d.events.map((e) => e.ts.getTime());
    assert.deepEqual(ts, [...ts].sort((a, b) => a - b), 'chronological');
    assert.equal(new Set(d.events.map((e) => e.id)).size, d.events.length, 'no event twice');
    assert.equal(d.truncated, true);
    assert.equal(d.totalEvents, total);
    assert.equal(d.omitted!.count, total - MAX_TIMELINE_EVENTS);
    const i = d.omitted!.afterIndex;
    assert.equal(d.events[i].id, `e${MAX_TIMELINE_EVENTS / 2 - 1}`);
    assert.equal(d.omitted!.from.getTime(), d.events[i].ts.getTime());
    assert.equal(d.omitted!.to.getTime(), d.events[i + 1].ts.getTime());
  }
});

test('detail: the head read asks for half the limit, not the whole of it (the middle of a long session is never read)', async () => {
  const long = detailService(MAX_TIMELINE_EVENTS + 1);
  await long.svc.detail('o', 'p', 's1');
  assert.deepEqual(long.reads, [{ kind: 'count' }, { kind: 'head', limit: MAX_TIMELINE_EVENTS / 2 }, { kind: 'tail', limit: MAX_TIMELINE_EVENTS / 2 }]);
  const short = detailService(10);
  await short.svc.detail('o', 'p', 's1');
  assert.deepEqual(short.reads, [{ kind: 'count' }, { kind: 'head', limit: MAX_TIMELINE_EVENTS }]);
});

test('detail: events deleted between the count and the reads make the head and the tail overlap: each event once, nothing reported as left out', async () => {
  // 5001 events at the count, then 2000 of them deleted (a session removal in progress): 3001 left, the head (2500) and the tail (2500) share 1999.
  const { svc } = detailService(MAX_TIMELINE_EVENTS + 1, (all) => { all.splice(100, 2000); });
  const d = await svc.detail('o', 'p', 's1');
  const ids = d.events.map((e) => e.id);
  assert.equal(ids.length, 3001);
  assert.equal(new Set(ids).size, ids.length, 'no event twice');
  assert.equal(ids[0], 'e0');
  assert.equal(ids[ids.length - 1], `e${MAX_TIMELINE_EVENTS}`);
  const ts = d.events.map((e) => e.ts.getTime());
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b), 'chronological');
  assert.deepEqual([d.truncated, d.totalEvents, d.omitted], [false, 3001, null]);
});

test('detail: everything deleted between the count and the reads is an empty timeline, not an error', async () => {
  const { svc } = detailService(MAX_TIMELINE_EVENTS + 1, (all) => { all.length = 0; });
  const d = await svc.detail('o', 'p', 's1');
  assert.deepEqual([d.events.length, d.truncated, d.totalEvents, d.omitted], [0, false, 0, null]);
});

test('detail: events inserted after the count land in the tail only: no duplicate, the end of the session is the real one', async () => {
  const { svc } = detailService(MAX_TIMELINE_EVENTS + 1, (all) => {
    for (let i = 0; i < 3; i++) all.push({ id: `n${i}`, ts: new Date((MAX_TIMELINE_EVENTS + 1 + i) * 1000), name: 'x', distinct_id: 'u1', props: {} });
  });
  const d = await svc.detail('o', 'p', 's1');
  const ids = d.events.map((e) => e.id);
  assert.equal(ids.length, MAX_TIMELINE_EVENTS);
  assert.equal(new Set(ids).size, ids.length, 'no event twice');
  assert.equal(ids[ids.length - 1], 'n2');
  assert.equal(d.truncated, true);
  // the count was taken before the insertions: 5001 - 5000 left out, off by the events inserted since (documented)
  assert.deepEqual([d.totalEvents, d.omitted!.count], [MAX_TIMELINE_EVENTS + 1, 1]);
});

test('detail: a session that grows past the limit after the count is capped at the limit', async () => {
  const { svc } = detailService(MAX_TIMELINE_EVENTS, (all) => {
    all.push({ id: 'late', ts: new Date(MAX_TIMELINE_EVENTS * 1000), name: 'x', distinct_id: 'u1', props: {} });
  });
  const d = await svc.detail('o', 'p', 's1');
  assert.equal(d.events.length, MAX_TIMELINE_EVENTS);
  assert.deepEqual([d.truncated, d.omitted], [false, null]);
});

test('list: a cursor Date.parse accepts but timestamptz does not, and a flag filter without "=", are 400 before any query', async () => {
  let queried = false;
  const svc = new ReplayService({ withOrg: async () => { queried = true; return []; } } as unknown as PrismaService, {} as S3Service, NO_ENT);
  const cursor = (v: string) => Buffer.from(JSON.stringify([v, 's1'])).toString('base64url');
  for (const v of ['1', '2026', '2026-01-01', '2026-02-31T00:00:00.000Z', '2026-01-01T00:00:00Z']) {
    await assert.rejects(svc.list('o', 'p', { cursor: cursor(v) }), /Invalid cursor/, v);
  }
  // A saved playlist filter reaches list() without the DTO's pattern.
  for (const flag of ['nokey', '=value']) await assert.rejects(svc.list('o', 'p', { flag } as never), /flag must be/, flag);
  assert.equal(queried, false);
  await svc.list('o', 'p', { cursor: cursor('2026-01-01T00:00:00.000Z'), flag: 'checkout=true' });
  assert.equal(queried, true);
});

test('list: the statement runs under a timeout below the transaction one, and a cancelled statement is a 503 that says what to do', async () => {
  let seen: { statementTimeoutMs?: number; timeout?: number } | undefined;
  const cancelled = Object.assign(new Error('Raw query failed'), { meta: { driverAdapterError: { cause: { code: '57014', message: 'canceling statement due to statement timeout' } } } });
  const svc = new ReplayService({ withOrg: async (_o: string, _fn: unknown, opts?: typeof seen) => { seen = opts; throw cancelled; } } as unknown as PrismaService, {} as S3Service, NO_ENT);
  await assert.rejects(svc.list('o', 'p', { url: '/x' }), (e: { status?: number; message?: string }) => e.status === 503 && /narrow/.test(e.message ?? ''));
  assert.equal(seen?.statementTimeoutMs, LIST_STATEMENT_TIMEOUT_MS);
  assert.ok(LIST_STATEMENT_TIMEOUT_MS < 10_000, 'under the default 10 s transaction timeout of withOrg: the database cancels first');
  // Any other failure stays itself.
  const other = new ReplayService({ withOrg: async () => { throw new Error('db down'); } } as unknown as PrismaService, {} as S3Service, NO_ENT);
  await assert.rejects(other.list('o', 'p', {}), /db down/);
});

test('list: the country filter takes at most 50 codes (DTO and saved playlist filters alike)', async () => {
  const codes = (n: number) => Array.from({ length: n }, (_, i) => `${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`).join(',');
  assert.deepEqual(await validationErrors(SessionsQuery, { country: codes(50) }), []);
  assert.deepEqual((await validationErrors(SessionsQuery, { country: codes(51) })).map((e) => e.split(':')[0]), ['country']);
  assert.deepEqual(await validationErrors(SessionsQuery, { country: 'fr,DE' }), []);
  let queried = false;
  const svc = new ReplayService({ withOrg: async () => { queried = true; return []; } } as unknown as PrismaService, {} as S3Service, NO_ENT);
  await assert.rejects(svc.list('o', 'p', { country: codes(51) }), /at most 50/);
  assert.equal(queried, false);
  await svc.list('o', 'p', { country: codes(50) });
  assert.equal(queried, true);
});

const chunk = (seq: number, from: number, to: number, full = seq === 0): FakeChunk => ({ seq, first_ts: new Date(from), last_ts: new Date(to), has_full_snapshot: full });

test('detail: replay is available when the chunks cover what the visitor did', async () => {
  // 100 events over 99 s, chunks from 0 to 99 s
  const { svc, projectReads } = detailService(100, undefined, { chunks: [chunk(0, 0, 50_000), chunk(1, 50_000, 99_000)] });
  const d = await svc.detail('o', 'p', 's1');
  assert.deepEqual(d.replay, { status: 'available', reason: null, possible: [] });
  assert.equal(projectReads(), 0, 'the project settings are only read for an unknown cause');
});

test('detail: a quota refusal mid-session is partial with the quota reason', async () => {
  const { svc } = detailService(100, undefined, { chunks: [chunk(0, 0, 40_000)], session: { replay_refused: 'quota', replay_state: 'on' } });
  assert.deepEqual((await svc.detail('o', 'p', 's1')).replay, { status: 'partial', reason: 'quota', possible: [] });
});

test('detail: an old session (every new column null, no chunk) is unknown with the likely causes', async () => {
  const project: ProjectNow = { replayEnabled: true, sampleRate: 0.5, triggers: false, banner: false, quotaFull: true, mobile: false };
  const { svc, projectReads } = detailService(10, undefined, { session: { has_replay: false }, project });
  const d = await svc.detail('o', 'p', 's1');
  assert.deepEqual(d.replay, { status: 'unknown', reason: null, possible: ['no_banner', 'quota', 'not_sampled', 'script_blocked'] });
  assert.equal(projectReads(), 1);
});

test('detail: the SDK reason, the server refusal and the purge each give their status', async () => {
  const cases: [Record<string, unknown>, unknown][] = [
    [{ replay_state: 'not_sampled' }, { status: 'not_recorded', reason: 'not_sampled', possible: [] }],
    [{ replay_state: 'script_blocked', replay_refused: 'no_consent' }, { status: 'not_recorded', reason: 'no_consent', possible: [] }],
    [{ replay_purged_at: new Date(), replay_state: 'on' }, { status: 'expired', reason: 'expired', possible: [] }],
  ];
  for (const [session, want] of cases) {
    const { svc } = detailService(10, undefined, { session });
    assert.deepEqual((await svc.detail('o', 'p', 's1')).replay, want, JSON.stringify(session));
  }
});
