import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ConsentService } from './consent.service.js';
import { defaultContent } from './consent.lib.js';

/** In-memory consent_configs: just enough of the Prisma surface used by get() and saveDraft(). */
function setup(initial?: { published?: boolean; settings?: Record<string, unknown> }) {
  const base = defaultContent();
  const rows: any[] = initial
    ? [{ id: 'c1', projectId: 'p1', version: 1, categories: base.categories, texts: base.texts, settings: initial.settings ?? base.settings, publishedAt: initial.published ? new Date() : null }]
    : [];
  const tx = {
    consentConfig: {
      findMany: async () => [...rows].sort((a, b) => b.version - a.version),
      updateMany: async ({ where, data }: any) => { const r = rows.find((x) => x.id === where.id && x.publishedAt === where.publishedAt); if (r) Object.assign(r, data); return { count: r ? 1 : 0 }; },
      findUniqueOrThrow: async ({ where }: any) => rows.find((x) => x.id === where.id),
      create: async ({ data }: any) => { const r = { id: `c${rows.length + 1}`, publishedAt: null, ...data }; rows.push(r); return r; },
    },
  };
  const prisma = { tenant: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const audit = { log: async () => undefined };
  const svc = new ConsentService(prisma as never, audit as never, { invalidate: () => undefined } as never);
  const t = { orgId: 'o1', principal: 'user:u1' } as never;
  return { svc, t, rows };
}

const stored = { enabled: true, exempt_analytics: true, respect_gpc: false, validity_days: 90, regions: 'always', style: { primary: '#123456' } };

test('saveDraft: a partial settings update keeps the other settings (published version as the base)', async () => {
  const s = setup({ published: true, settings: stored });
  const row = await s.svc.saveDraft(s.t, 'p1', { settings: { enabled: false } });
  assert.deepEqual(row.settings, { ...stored, enabled: false });
  assert.equal(row.version, 2);
});

test('saveDraft: a second partial update builds on the draft; an empty or absent settings leaves everything as is', async () => {
  const s = setup({ published: true, settings: stored });
  await s.svc.saveDraft(s.t, 'p1', { settings: { validity_days: 30 } });
  const second = await s.svc.saveDraft(s.t, 'p1', { settings: { regions: 'eu' } });
  assert.deepEqual(second.settings, { ...stored, validity_days: 30, regions: 'eu' });
  const emptySettings = await s.svc.saveDraft(s.t, 'p1', { settings: {} });
  assert.deepEqual(emptySettings.settings, second.settings);
  const noSettings = await s.svc.saveDraft(s.t, 'p1', { categories: second.categories as unknown[] });
  assert.deepEqual(noSettings.settings, second.settings);
});

test('saveDraft: unknown settings fields are dropped, invalid ones refused, nothing stored on refusal', async () => {
  const s = setup({ published: true, settings: stored });
  const row = await s.svc.saveDraft(s.t, 'p1', { settings: { surprise: 1 } });
  assert.deepEqual(row.settings, stored);
  await assert.rejects(s.svc.saveDraft(s.t, 'p1', { settings: { validity_days: 1000 } }), /validity_days/);
  assert.deepEqual(s.rows.find((r) => !r.publishedAt).settings, stored);
});

test('saveDraft: with no stored configuration the defaults are the base', async () => {
  const s = setup();
  const row = await s.svc.saveDraft(s.t, 'p1', { settings: { enabled: false } });
  assert.deepEqual(row.settings, { ...defaultContent().settings, enabled: false });
});

test('saveDraft: only a unique violation is "another draft was created"; any other failure is not reported as a conflict', async () => {
  for (const [err, expected] of [[Object.assign(new Error('unique'), { code: 'P2002' }), /Another draft/], [new Error('db down'), /db down/], [Object.assign(new Error('timeout'), { code: 'P2028' }), /timeout/]] as const) {
    const s = setup();
    const prisma = { tenant: async (fn: (t: unknown) => unknown) => fn({ consentConfig: { findMany: async () => [], create: async () => { throw err; } } }) };
    const svc = new ConsentService(prisma as never, { log: async () => undefined } as never, { invalidate: () => undefined } as never);
    await assert.rejects(svc.saveDraft(s.t, 'p1', {}), expected);
    await assert.rejects(svc.saveDraft(s.t, 'p1', {}), (e: Error) => (expected.test('Another draft') ? e.constructor.name === 'ConflictException' : e.constructor.name !== 'ConflictException'));
  }
});

/** A consent journal of `total` rows read through the same keyset calls as exportCsv; `audit` records what the export logged. */
function exporter(total: number) {
  const row = (i: number) => ({ id: `id${String(i).padStart(7, '0')}`, ts: new Date(1_800_000_000_000 - i * 1000), consentId: `c${i}`, policyVersion: 1, source: 'banner', country: 'FR', choices: { analytics: true } });
  const audits: Record<string, unknown>[] = [];
  const tx = {
    consentLog: {
      findMany: async ({ take, cursor, skip }: { take: number; cursor?: { id: string }; skip?: number }) => {
        const start = cursor ? Number(cursor.id.slice(2)) + (skip ?? 0) : 0;
        return Array.from({ length: Math.max(0, Math.min(take, total - start)) }, (_, k) => row(start + k));
      },
    },
  };
  const svc = new ConsentService({ tenant: async (fn: (t: typeof tx) => unknown) => fn(tx) } as never, { log: async (...a: unknown[]) => { audits.push(a[4] as Record<string, unknown>); } } as never, {} as never);
  return { svc, audits, t: { orgId: 'o1', principal: 'user:u1' } as never };
}

test('exportCsv: up to 100 000 rows are exported whole, one more is reported as truncated (header + audit), nothing silently dropped', async () => {
  for (const [total, rows, truncated] of [[0, 0, false], [1, 1, false], [4999, 4999, false], [5000, 5000, false], [99_999, 99_999, false], [100_000, 100_000, false], [100_001, 100_000, true], [150_000, 100_000, true]] as const) {
    const e = exporter(total);
    const r = await e.svc.exportCsv(e.t, 'p1', {} as never);
    assert.equal(r.csv.split('\r\n').length - 2, rows, `${total} rows`); // header line and the final empty one
    assert.equal(r.truncated, truncated, `${total} rows`);
    assert.deepEqual(e.audits[0], { rows, ...(truncated ? { truncated } : {}) });
  }
});
