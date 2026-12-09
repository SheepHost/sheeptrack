import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { LIMITS } from '@sheeptrack/protocol';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { IngestController } from './ingest.controller.js';
import { IngestService } from './ingest.service.js';

const GOOD = 'pk_good';

/** Service over a fake database that knows the projects of `keys` (key -> allowed origins); counts key lookups. */
function setup(limits: Record<string, number> = {}, opts: { keys?: Record<string, string[]>; consentVersion?: number } = {}) {
  const keys = opts.keys ?? { [GOOD]: [] };
  const lookups: string[] = [];
  const consentCreates: { consentId: string; choices: unknown; source: string }[] = [];
  const consentRows: { id: string; ts: Date; data: { projectId: string; consentId: string; policyVersion: number; source: string; choices: unknown } }[] = [];
  const tx = {
    consentConfig: { findFirst: async () => (opts.consentVersion === undefined ? null : { version: opts.consentVersion, settings: { enabled: true } }) },
    consentLog: {
      create: async ({ data }: { data: never }) => {
        consentCreates.push(data);
        const row = { id: `row${consentCreates.length}`, ts: new Date(), data };
        consentRows.push(row);
        return { id: row.id, ts: row.ts };
      },
      // the newest row of a consent id, like the real query (ties: the last one stored)
      findFirst: async ({ where }: { where: { projectId: string; consentId: string } }) => {
        const row = consentRows.filter((x) => x.data.projectId === where.projectId && x.data.consentId === where.consentId).pop();
        return row && { id: row.id, ts: row.ts, policyVersion: row.data.policyVersion, source: row.data.source, choices: row.data.choices };
      },
    },
  };
  const prisma = {
    withOrg: async (_org: string, fn: (t: typeof tx) => unknown) => fn(tx),
    project: {
      findFirst: async ({ where }: { where: { OR: { publicKey?: string }[] } }) => {
        const key = where.OR[0].publicKey!;
        lookups.push(key);
        if (!(key in keys)) return null;
        return {
          id: `p_${key}`, organizationId: 'o1', allowedOrigins: keys[key], allowedAppIds: [], environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1,
          replaySampleRate: 1, replayQuotaMonth: null, settings: {}, organization: { status: 'active', plan: { limits } },
        };
      },
    },
  };
  const svc = new IngestService(prisma as never, {} as never, {} as never, { country: () => undefined } as never, {} as never, {} as never, { limitsFor: async (o: { plan: { limits: object } }) => ({ ingest_rps: 1000, ...o.plan.limits }) } as never);
  return { svc, lookups, consentCreates, ctrl: new IngestController(svc) };
}

const req = (ip: string, body: Buffer | string = Buffer.alloc(0)) =>
  ({ ip, headers: {}, body: Buffer.isBuffer(body) ? body : Buffer.from(body) }) as never;
const batchBody = (key: string) => JSON.stringify({ api_key: key, sent_at: new Date().toISOString(), batch: [] });
const status = async (p: Promise<unknown>) => {
  try { await p; return 'ok'; } catch (e) { return (e as Error).constructor.name; }
};

test('ingest guard: valid keys behave as before, and the per-key budget is charged once per request', async () => {
  const { svc } = setup({ ingest_rps: 2 }); // burst 4 on the key and on the org
  const r = req('203.0.113.1');
  const body = Buffer.from(batchBody(GOOD));
  const outcomes: string[] = [];
  for (let i = 0; i < 6; i++) {
    outcomes.push(await status((async () => {
      const adm = await svc.admitBody(r, undefined, body);
      await svc.gate(r, GOOD, true, adm);
    })()));
  }
  // 4 pass: a double charge (admission + gate) would stop at 2
  assert.deepEqual(outcomes, ['ok', 'ok', 'ok', 'ok', 'TooManyRequestsException', 'TooManyRequestsException']);
});

test('ingest guard: GET gates (no per-key budget) accept a valid key and refuse a wrong one', async () => {
  const { svc } = setup();
  const r = req('203.0.113.2');
  assert.equal((await svc.gate(r, GOOD, false)).id, 'p_pk_good');
  assert.equal(await status(svc.gate(r, 'pk_nope', false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, undefined, false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, 'sk_private', false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, `pk_${'a'.repeat(98)}`, false)), 'UnauthorizedException', '101 characters');
});

test('ingest guard: a wrong key is answered 401 every time, never 429 (the SDKs stop on 401 and retry for ever on 429)', async () => {
  const { svc, lookups } = setup();
  const r = req('203.0.113.3');
  // The same revoked key coming back (what an SDK does, and every site behind a shared IP): 401 at the 11th, 50th, 500th attempt and beyond
  const seen: string[] = [];
  for (let i = 0; i < 600; i++) seen.push(await status(svc.gate(r, 'pk_revoked', false)));
  assert.deepEqual([...new Set(seen)], ['UnauthorizedException'], 'no 429 at any attempt');
  assert.deepEqual([seen[10], seen[49], seen[499], seen[599]], Array(4).fill('UnauthorizedException'));
  assert.equal(lookups.length, 1, 'one database lookup: the negative cache answers the rest, without any budget');
  // keys that cannot exist (format, length) never reach the database or a budget
  const malformed: string[] = [];
  for (let i = 0; i < 600; i++) malformed.push(await status(svc.gate(r, i % 2 ? 'sk_private' : `pk_${'a'.repeat(98)}`, false)));
  assert.deepEqual([...new Set(malformed)], ['UnauthorizedException']);
  assert.equal(lookups.length, 1);
  // a valid key from the same address is untouched, as is another client
  assert.equal((await svc.gate(r, GOOD, false)).id, 'p_pk_good');
  assert.equal(await status(svc.gate(req('203.0.113.4'), 'pk_wrong', false)), 'UnauthorizedException');
});

test('ingest guard: the only 429 an unknown key can meet is the anonymous budget of cold lookups, and it ends', async () => {
  const { svc, lookups } = setup();
  const r = req('203.0.113.30');
  const seen: string[] = [];
  for (let i = 0; i < 80; i++) seen.push(await status(svc.gate(r, `pk_cold${i}`, false))); // 80 distinct keys never seen before
  assert.deepEqual(seen.slice(0, 50), Array(50).fill('UnauthorizedException'), 'the first 50 lookups are answered');
  assert.ok(seen.slice(50).every((x) => x === 'TooManyRequestsException'), 'then "slow down", with the budget refilling at 20/s');
  assert.ok(lookups.length <= 52);
  // a key whose lookup was answered is not "cold" any more: 401, not 429, although the budget is spent
  assert.equal(await status(svc.gate(r, 'pk_cold0', false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, 'pk_cold49', false)), 'UnauthorizedException');
});

test('ingest guard: addresses of one IPv6 /64 share the anonymous budget, another /64 does not', async () => {
  const { svc } = setup();
  for (let i = 0; i < 50; i++) await status(svc.gate(req(`2001:db8:aa:bb:${i}::${i}`), `pk_w${i}`, false));
  assert.equal(await status(svc.gate(req('2001:db8:aa:bb:ffff:ffff:ffff:ffff'), 'pk_wnew', false)), 'TooManyRequestsException');
  assert.equal(await status(svc.gate(req('2001:db8:aa:bc::1'), 'pk_wnew', false)), 'UnauthorizedException');
});

test('ingest guard: random keys cannot force a database lookup per request', async () => {
  const { svc, lookups } = setup();
  const r = req('203.0.113.5');
  for (let i = 0; i < 200; i++) await status(svc.gate(r, `pk_rand${i}`, false));
  assert.ok(lookups.length <= 52, `${lookups.length} lookups for 200 unknown keys`); // anonymous burst of 50 (+ refill during the loop)
  // a proven key is still served from the same address
  assert.equal(await status(svc.gate(r, GOOD, false)), 'TooManyRequestsException' /* anonymous budget gone: first sight of a key */);
  assert.equal((await svc.gate(req('203.0.113.6'), GOOD, false)).id, 'p_pk_good');
  assert.equal((await svc.gate(req('203.0.113.6'), GOOD, false)).id, 'p_pk_good', 'second request: proven, no anonymous token');
});

test('ingest guard: throttleIp groups IPv6 by /64 and keeps IPv4 apart', () => {
  const { svc } = setup();
  // burst 400, refill 200/s: 1 000 calls from 1 000 addresses of one /64 must hit the limit whatever the speed of the machine
  let refused = 0;
  for (let i = 0; i < 1000; i++) {
    try { svc.throttleIp(req(`2001:db8:1:1:${i.toString(16)}::1`)); } catch (e) { if (e instanceof TooManyRequestsException) refused++; else throw e; }
  }
  assert.ok(refused >= 400, `${refused} refused out of 1000`);
  let again = 0; // another address of the same /64 is refused too (a token or two may have refilled meanwhile)
  for (let i = 0; i < 20; i++) { try { svc.throttleIp(req('2001:db8:1:1::abcd')); } catch (e) { if (e instanceof TooManyRequestsException) again++; else throw e; } }
  assert.ok(again >= 18, `${again} refused out of 20`);
  svc.throttleIp(req('2001:db8:1:2::1'));
  svc.throttleIp(req('203.0.113.9'));
});

test('ingest guard: the JSON of an anonymous caller is not parsed once its budget is spent', async () => {
  const { ctrl } = setup();
  const garbage = req('203.0.113.10', 'this is not json');
  // within the budget the body is parsed (and refused as such)
  assert.equal(await status(ctrl.events(garbage, 'pk_x')), 'BadRequestException');
  for (let i = 0; i < 60; i++) await status(ctrl.events(req('203.0.113.10', batchBody(`pk_x${i}`))));
  assert.equal(await status(ctrl.events(garbage, 'pk_x')), 'TooManyRequestsException', 'refused before JSON.parse (it would have been a 400)');
});

test('ingest guard: oversized bodies are refused before inflating, on every JSON endpoint', async () => {
  const { ctrl } = setup();
  const big = Buffer.alloc(LIMITS.eventBatchBytes + 1, 0x20);
  assert.equal(await status(ctrl.events(req('203.0.113.11', big), GOOD)), 'PayloadTooLargeException');
  assert.equal(await status(ctrl.consent(req('203.0.113.11', big), GOOD)), 'PayloadTooLargeException');
  assert.equal(await status(ctrl.flags(req('203.0.113.11', big), GOOD)), 'PayloadTooLargeException');
  // exactly at the limit is let through to the parser
  const edge = Buffer.alloc(LIMITS.eventBatchBytes, 0x20);
  assert.equal(await status(ctrl.events(req('203.0.113.11', edge), GOOD)), 'BadRequestException');
  // a gzip bomb stays capped
  const bomb = gzipSync(Buffer.alloc(3 * LIMITS.eventBatchBytes, 0x20));
  assert.equal(await status(ctrl.events(req('203.0.113.11', bomb), GOOD)), 'PayloadTooLargeException');
  assert.equal(await status(ctrl.events(req('203.0.113.11', Buffer.from([0x1f, 0x8b, 1, 2, 3])), GOOD)), 'BadRequestException');
});

test('ingest guard: a wrong guess of the sniffer neither admits nor rejects', async () => {
  const { svc } = setup();
  const r = req('203.0.113.12');
  // head shows a valid key, the real top-level key is wrong: admitted for the parse, refused by the gate
  const sneaky = Buffer.from(`{"x":{"api_key":"${GOOD}"},"api_key":"pk_evil","batch":[]}`);
  await svc.gate(req('203.0.113.13'), GOOD, false); // make GOOD proven
  const adm = await svc.admitBody(r, undefined, sneaky);
  assert.equal(adm.key, GOOD);
  assert.equal(await status(svc.gate(r, 'pk_evil', true, adm)), 'UnauthorizedException');
  // head shows a wrong key but the real one is valid: still served
  const nested = Buffer.from(`{"x":{"api_key":"pk_decoy"},"api_key":"${GOOD}","batch":[]}`);
  const adm2 = await svc.admitBody(r, undefined, nested);
  assert.equal((await svc.gate(r, GOOD, true, adm2)).id, 'p_pk_good');
});

test('ingest guard: end to end through the controller, valid batch and query key', async () => {
  const { svc } = setup();
  svc.ingestEvents = (async () => ({ accepted: 0 })) as never;
  const ctrl = new IngestController(svc);
  assert.deepEqual(await ctrl.events(req('203.0.113.14', batchBody(GOOD))), { accepted: 0 });
  assert.deepEqual(await ctrl.events(req('203.0.113.14', gzipSync(batchBody(GOOD)))), { accepted: 0 }, 'gzip body');
  // key only in the query string (no api_key in the body): the batch fails on shape, not on the key
  assert.notEqual(await status(ctrl.events(req('203.0.113.14', '{"batch":[]}'), GOOD)), 'UnauthorizedException');
  assert.equal(await status(ctrl.events(req('203.0.113.14', '{"batch":[]}'), 'pk_nope')), 'UnauthorizedException');
});

const reqO = (ip: string, body: string, origin: string) => ({ ip, headers: { origin }, body: Buffer.from(body) }) as never;

test('ingest guard: the hinted key refused (origin) does not turn away the real key of the body, and the real key stays judged on its own', async () => {
  const { svc } = setup({}, { keys: { pk_a: ['https://a.test'], pk_b: ['*'] } });
  svc.ingestEvents = (async () => ({ accepted: 0 })) as never;
  const ctrl = new IngestController(svc);
  assert.equal(await status(svc.gate(reqO('203.0.113.40', '', 'https://b.test'), 'pk_a', false)), 'ForbiddenException'); // proves pk_a (still refused here)
  // head of the body shows pk_a, the real top-level key is pk_b, valid for this origin
  const mixed = `{"x":{"api_key":"pk_a"},"api_key":"pk_b","batch":[]}`;
  assert.deepEqual(await ctrl.events(reqO('203.0.113.40', mixed, 'https://b.test')), { accepted: 0 }, 'before: 403 from the hint');
  // the real key is pk_a itself: refused for this origin, as ever
  assert.equal(await status(ctrl.events(reqO('203.0.113.40', `{"api_key":"pk_a","batch":[]}`, 'https://b.test'))), 'ForbiddenException');
  // and allowed from its own origin
  assert.deepEqual(await ctrl.events(reqO('203.0.113.40', `{"api_key":"pk_a","batch":[]}`, 'https://a.test')), { accepted: 0 });
  // a real key that is wrong is still refused, whatever the hint
  assert.equal(await status(ctrl.events(reqO('203.0.113.40', `{"x":{"api_key":"pk_a"},"api_key":"pk_nope","batch":[]}`, 'https://a.test'))), 'UnauthorizedException');
});

test('ingest guard: with no anonymous budget left, a refused hint keeps its own answer (403), not a 429', async () => {
  const { svc } = setup({}, { keys: { pk_a: ['https://a.test'], pk_b: ['*'] } });
  const ip = '203.0.113.41';
  await status(svc.gate(reqO(ip, '', 'https://b.test'), 'pk_a', false)); // proven
  for (let i = 0; i < 60; i++) await status(svc.gate(reqO(ip, '', 'https://b.test'), `pk_cold${i}`, false)); // drains the budget of the IP
  const adm = svc.admitBody(reqO(ip, '', 'https://b.test'), undefined, Buffer.from('{"api_key":"pk_a","batch":[]}'));
  await assert.rejects(adm, { status: 403 });
});

test('ingest guard: a policy_version newer than the published consent policy is a 400; the published one and older ones are stored', async () => {
  const { svc, consentCreates } = setup({}, { consentVersion: 3 });
  const p = await svc.gate(req('203.0.113.42'), GOOD, false);
  const receipt = (policy_version: number) => ({ consent_id: 'c1', policy_version, source: 'banner', choices: { analytics: true } });
  await assert.rejects(svc.recordConsent(p, receipt(4), '203.0.113.42'), { status: 400, message: /newer than the published policy/ });
  await assert.rejects(svc.recordConsent(p, receipt(1_000_000), '203.0.113.42'), { status: 400 });
  assert.equal(consentCreates.length, 0, 'nothing stored for a refused receipt');
  await svc.recordConsent(p, receipt(3), '203.0.113.42');
  await svc.recordConsent(p, receipt(2), '203.0.113.42');
  assert.equal(consentCreates.length, 2);
  await assert.rejects(svc.recordConsent(p, receipt(-1), '203.0.113.42'), { status: 400 });
  await assert.rejects(svc.recordConsent(p, { ...receipt(1.5) }, '203.0.113.42'), { status: 400 });
});

test('ingest guard: without any published consent config, any policy_version is accepted (consent handled outside SheepTrack)', async () => {
  const { svc, consentCreates } = setup();
  const p = await svc.gate(req('203.0.113.43'), GOOD, false);
  await svc.recordConsent(p, { consent_id: 'c1', policy_version: 99, source: 'api', choices: { analytics: false } }, undefined);
  assert.equal(consentCreates.length, 1);
});

const ipN = (i: number) => `198.51.${100 + (i >> 8)}.${i & 255}`; // a different client IP each time: the per-IP limit never gets in the way
const receipt = (consent_id: string, over: Record<string, unknown> = {}) => ({ consent_id, policy_version: 1, source: 'banner', choices: { analytics: true }, ...over });

test('consent receipts: the per-project limit is 50 a second with a burst of 200; two projects do not share it', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup({}, { keys: { [GOOD]: [], pk_other: [] } });
    const a = await svc.gate(req('203.0.113.50'), GOOD, false);
    const b = await svc.gate(req('203.0.113.50'), 'pk_other', false);
    for (let i = 0; i < 200; i++) await svc.recordConsent(a, receipt(`a${i}`), ipN(i));
    assert.equal(consentCreates.length, 200, 'just under the limit: all stored');
    await assert.rejects(svc.recordConsent(a, receipt('a200'), ipN(200)), (e: unknown) => e instanceof TooManyRequestsException);
    assert.equal(consentCreates.length, 200, 'just above: refused, nothing stored');
    await svc.recordConsent(b, receipt('b0'), ipN(201)); // the other project has its own budget
    assert.equal(consentCreates.length, 201);
    mock.timers.tick(20); // 1 token back at 50/s
    await svc.recordConsent(a, receipt('a200'), ipN(202));
    await assert.rejects(svc.recordConsent(a, receipt('a201'), ipN(203)), (e: unknown) => e instanceof TooManyRequestsException);
    // a receipt refused by the project limit is not remembered: its retry is stored once there is room
    mock.timers.tick(1000);
    await svc.recordConsent(a, receipt('a201'), ipN(204));
    assert.equal(consentCreates.length, 203);
  } finally { mock.timers.reset(); }
});

test('consent receipts: an identical repeat for the same consent id is answered with the stored row, not stored again, not charged', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup();
    const p = await svc.gate(req('203.0.113.51'), GOOD, false);
    const first = await svc.recordConsent(p, receipt('c1', { choices: { analytics: true, replay: false } }), ipN(0));
    assert.deepEqual(first, { id: 'row1' });
    // same content, choices in another key order: a duplicate, with the answer the client expects
    assert.deepEqual(await svc.recordConsent(p, receipt('c1', { choices: { replay: false, analytics: true } }), ipN(1)), { id: 'row1' });
    assert.equal(consentCreates.length, 1);
    // a different consent id, another policy version, source or choice is a new receipt
    await svc.recordConsent(p, receipt('c2', { choices: { analytics: true, replay: false } }), ipN(2));
    await svc.recordConsent(p, receipt('c1', { policy_version: 2, choices: { analytics: true, replay: false } }), ipN(3));
    await svc.recordConsent(p, receipt('c1', { source: 'sheet', policy_version: 2, choices: { analytics: true, replay: false } }), ipN(4));
    assert.equal(consentCreates.length, 4);
    // withdrawal flow: consent, withdrawal, then the same consent again are three rows; a repeat of the withdrawal is not
    await svc.recordConsent(p, receipt('w1'), ipN(5));
    const out = await svc.recordConsent(p, receipt('w1', { source: 'withdraw', choices: { analytics: false } }), ipN(6));
    assert.equal(consentCreates.length, 6);
    assert.deepEqual(await svc.recordConsent(p, receipt('w1', { source: 'withdraw', choices: { analytics: false } }), ipN(7)), out);
    await svc.recordConsent(p, receipt('w1'), ipN(8));
    assert.equal(consentCreates.length, 7, 'consenting again after a withdrawal is stored');
    // the window is 60 seconds
    mock.timers.tick(59_000);
    await svc.recordConsent(p, receipt('w1'), ipN(9));
    assert.equal(consentCreates.length, 7);
    mock.timers.tick(2000);
    await svc.recordConsent(p, receipt('w1'), ipN(10));
    assert.equal(consentCreates.length, 8);
  } finally { mock.timers.reset(); }
});

test('consent receipts: a withdrawal or a change for a known consent id is stored while the project budget for new ids is empty', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup();
    const p = await svc.gate(req('203.0.113.52'), GOOD, false);
    for (let i = 0; i < 200; i++) await svc.recordConsent(p, receipt(`d${i}`), ipN(i));
    await assert.rejects(svc.recordConsent(p, receipt('new'), ipN(300)), { status: 429 });
    assert.equal(consentCreates.length, 200);
    // a withdrawal for an id never stored revokes nothing: it is charged to the new-id budget like any new receipt
    await assert.rejects(svc.recordConsent(p, receipt('unknown', { source: 'withdraw', choices: { analytics: false } }), ipN(301)), { status: 429 });
    assert.equal(consentCreates.length, 200);
    // known ids: the withdrawal of a grant and a change are stored, a flood of new ids cannot hold them back
    await svc.recordConsent(p, receipt('d7', { source: 'withdraw', choices: { analytics: false } }), ipN(302));
    await svc.recordConsent(p, receipt('d8', { choices: { analytics: true, replay: true } }), ipN(303));
    assert.equal(consentCreates.length, 202);
    // a repeat is answered even then, and is not stored
    assert.deepEqual(await svc.recordConsent(p, receipt('d7', { source: 'withdraw', choices: { analytics: false } }), ipN(304)), { id: 'row201' });
    assert.equal(consentCreates.length, 202);
    // the per-IP limit still applies to withdrawals
    for (let i = 0; i < 100; i++) await svc.recordConsent(p, receipt('d9', { choices: { analytics: i % 2 === 0 ? false : true } }), '203.0.113.99').catch(() => {});
    await assert.rejects(svc.recordConsent(p, receipt('d1', { source: 'withdraw', choices: { analytics: false } }), '203.0.113.99'), { status: 429 });
  } finally { mock.timers.reset(); }
});

test('consent receipts: the project backstop (150 a second, burst 600) stops changes, never a withdrawal, and gives room back', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup();
    const p = await svc.gate(req('203.0.113.54'), GOOD, false);
    // 120 ids, each stored once, then 4 changes each (under the per-id burst of 5): 120 + 480 = 600 stored receipts
    for (let i = 0; i < 120; i++) await svc.recordConsent(p, receipt(`k${i}`), ipN(i));
    let n = 0;
    const flip = (id: number, round: number) => svc.recordConsent(p, receipt(`k${id}`, { choices: { analytics: true, replay: round % 2 === 0 } }), ipN(1000 + n++));
    for (let round = 1; round <= 4; round++) for (let id = 0; id < 120; id++) await flip(id, round);
    assert.equal(consentCreates.length, 600, 'just under the backstop');
    await assert.rejects(flip(0, 5), { status: 429 });
    assert.equal(consentCreates.length, 600);
    // the refused change did not use a token of its consent id: k0 has made 4 changes, one token is left
    mock.timers.tick(7); // 1 token back at 150/s
    await flip(0, 5);
    assert.equal(consentCreates.length, 601);
    await assert.rejects(flip(0, 6), { status: 429 }, 'k0 has now used its own budget');
    // the backstop is empty again, yet a withdrawal is stored (it is not charged to it)
    await svc.recordConsent(p, receipt('k1', { source: 'withdraw', choices: { analytics: false } }), ipN(3000));
    await svc.recordConsent(p, receipt('k2', { source: 'withdraw', choices: { analytics: false, replay: false } }), ipN(3001));
    assert.equal(consentCreates.length, 603);
    // and it did not use up the backstop token that a change then needs
    mock.timers.tick(7);
    await flip(3, 5);
    assert.equal(consentCreates.length, 604);
  } finally { mock.timers.reset(); }
});

test('consent receipts: one consent id may change 5 times in a burst, then once every 10 seconds; other ids are not affected', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup();
    const p = await svc.gate(req('203.0.113.57'), GOOD, false);
    let n = 0;
    const flip = (id: string, i: number) => svc.recordConsent(p, receipt(id, { choices: { analytics: i % 2 === 0 } }), ipN(n++));
    await flip('x', 0); // a new id is stored and not charged to its own budget
    for (let i = 1; i <= 5; i++) await flip('x', i);
    assert.equal(consentCreates.length, 6, 'just under: the creation and 5 changes');
    await assert.rejects(flip('x', 6), { status: 429 });
    assert.equal(consentCreates.length, 6, 'just above: refused, nothing stored');
    // a second id has its own budget
    await flip('y', 0);
    for (let i = 1; i <= 5; i++) await flip('y', i);
    assert.equal(consentCreates.length, 12);
    await assert.rejects(flip('y', 6), { status: 429 });
    // 10 seconds give one change back (9.9 s do not)
    mock.timers.tick(9_900);
    await assert.rejects(flip('x', 6), { status: 429 });
    mock.timers.tick(100);
    await flip('x', 6);
    assert.equal(consentCreates.length, 13);
    await assert.rejects(flip('x', 7), { status: 429 });
    // an identical repeat is answered without using the budget
    assert.deepEqual(await flip('x', 6), { id: 'row13' });
  } finally { mock.timers.reset(); }
});

test('consent receipts: a withdrawal over the per-id budget is a repeat when the newest row is a withdrawal, else a 429; the project budget never stops it', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup();
    const p = await svc.gate(req('203.0.113.58'), GOOD, false);
    let n = 0;
    const withdraw = (id: string, choices: Record<string, boolean> = { analytics: false }) => svc.recordConsent(p, receipt(id, { source: 'withdraw', choices }), ipN(n++));
    // new ids drain the project budget for new ids
    for (let i = 0; i < 200; i++) await svc.recordConsent(p, receipt(`d${i}`), ipN(n++));
    await assert.rejects(svc.recordConsent(p, receipt('fresh'), ipN(n++)), { status: 429 });
    // still stored: a withdrawal of a known id
    await withdraw('d1');
    assert.equal(consentCreates.length, 201);
    // exhaust d2's own budget with changes, the newest row being a grant: the withdrawal is refused
    for (let i = 0; i < 5; i++) await svc.recordConsent(p, receipt('d2', { choices: { analytics: true, replay: i % 2 === 1 } }), ipN(n++));
    assert.equal(consentCreates.length, 206);
    await assert.rejects(withdraw('d2', { analytics: false, replay: false }), { status: 429 });
    assert.equal(consentCreates.length, 206);
    // after 10 s the withdrawal is stored; then, over budget again, a further withdrawal is answered with that row
    mock.timers.tick(10_000);
    const stored = await withdraw('d2', { analytics: false, replay: false });
    assert.deepEqual(stored, { id: 'row207' });
    assert.deepEqual(await withdraw('d2', { analytics: false }), stored, 'over budget, newest is a withdrawal: answered like a repeat');
    assert.equal(consentCreates.length, 207);
  } finally { mock.timers.reset(); }
});

test('consent receipts: a refused withdrawal stops ingestion from accepting events under the old grant, until it is stored', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup({}, { consentVersion: 1 });
    const p = await svc.gate(req('203.0.113.60'), GOOD, false);
    const state = (id: string) => ({ id, categories: { analytics: true } }) as never;
    let n = 0;
    const flip = (id: string, on: boolean) => svc.recordConsent(p, receipt(id, { choices: { analytics: true, replay: on } }), ipN(n++));
    // refused by the budget of the consent id
    await flip('a1', true);
    for (let i = 1; i <= 5; i++) await flip('a1', i % 2 === 0);
    assert.equal(await svc.allows(p, 'analytics', state('a1')), true, 'the grant is valid before the withdrawal');
    await assert.rejects(svc.recordConsent(p, receipt('a1', { source: 'withdraw', choices: { analytics: false } }), ipN(n++)), { status: 429 });
    assert.equal(await svc.allows(p, 'analytics', state('a1')), false, 'refused withdrawal: events are no longer accepted');
    mock.timers.tick(60_000); // the 30 s cache of the consent state has expired: the hold still applies
    assert.equal(await svc.allows(p, 'analytics', state('a1')), false);
    assert.equal(await svc.allows(p, 'analytics', state('other')), false, 'an unrelated consent id has no stored grant');
    // the retry is stored; the state then comes from the stored withdrawal
    const before = consentCreates.length;
    await svc.recordConsent(p, receipt('a1', { source: 'withdraw', choices: { analytics: false } }), ipN(n++));
    assert.equal(consentCreates.length, before + 1);
    assert.equal(await svc.allows(p, 'analytics', state('a1')), false);
    // a grant stored afterwards is honoured again (the hold is gone)
    mock.timers.tick(10_000);
    await flip('a1', true);
    assert.equal(await svc.allows(p, 'analytics', state('a1')), true);
    // another consent id is not touched by the hold of a1
    await flip('b1', true);
    assert.equal(await svc.allows(p, 'analytics', state('b1')), true);
  } finally { mock.timers.reset(); }
});

test('consent receipts: a withdrawal refused by the per-IP limit also stops ingestion from using the old grant', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup({}, { consentVersion: 1 });
    const p = await svc.gate(req('203.0.113.61'), GOOD, false);
    const state = { id: 'v1', categories: { analytics: true } } as never;
    await svc.recordConsent(p, receipt('v1'), ipN(0));
    assert.equal(await svc.allows(p, 'analytics', state), true);
    const ip = '203.0.113.99';
    for (let i = 0; i < 100; i++) await svc.recordConsent(p, receipt(`f${i}`), ip); // the whole burst of the IP (new ids, within the project budget)
    await assert.rejects(svc.recordConsent(p, receipt('v1', { source: 'withdraw', choices: { analytics: false } }), ip), { status: 429 });
    const stored = consentCreates.length;
    assert.equal(await svc.allows(p, 'analytics', state), false);
    // a refused grant (not a withdrawal) changes nothing for another id
    const g = { id: 'g9', categories: { analytics: true } } as never;
    await svc.recordConsent(p, receipt('g9'), ipN(1));
    assert.equal(await svc.allows(p, 'analytics', g), true);
    await assert.rejects(svc.recordConsent(p, receipt('g9', { choices: { analytics: true, replay: true } }), ip), { status: 429 });
    assert.equal(await svc.allows(p, 'analytics', g), true, 'a refused grant leaves the stored state alone');
    // a withdrawal-shaped body without a valid consent id is refused before anything is held
    await assert.rejects(svc.recordConsent(p, { consent_id: '', choices: {} }, ip), { status: 400 });
    assert.equal(consentCreates.length, stored + 1);
  } finally { mock.timers.reset(); }
});

test('consent receipts: grant, withdraw, grant again are all stored, and a repeat is judged against the newest stored row only', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    const { svc, consentCreates } = setup();
    const p = await svc.gate(req('203.0.113.55'), GOOD, false);
    const grant = receipt('g1');
    const withdraw = receipt('g1', { source: 'withdraw', choices: { analytics: false } });
    assert.deepEqual(await svc.recordConsent(p, grant, ipN(0)), { id: 'row1' });
    assert.deepEqual(await svc.recordConsent(p, withdraw, ipN(1)), { id: 'row2' });
    assert.deepEqual(await svc.recordConsent(p, grant, ipN(2)), { id: 'row3' }, 'the same grant as the first receipt is new: the newest row is the withdrawal');
    assert.equal(consentCreates.length, 3);
    // identical to the newest row: answered with it, stored once
    assert.deepEqual(await svc.recordConsent(p, grant, ipN(3)), { id: 'row3' });
    assert.equal(consentCreates.length, 3);
    // another server instance on the same database, with no memory of the above
    const priv = svc as never as { prisma: never; entitlements: never };
    const other = new IngestService(priv.prisma, {} as never, {} as never, { country: () => undefined } as never, {} as never, {} as never, priv.entitlements);
    const p2 = await other.gate(req('203.0.113.56'), GOOD, false);
    assert.deepEqual(await other.recordConsent(p2, withdraw, ipN(4)), { id: 'row4' }, 'a withdrawal is stored by the other instance');
    assert.deepEqual(await svc.recordConsent(p, grant, ipN(5)), { id: 'row5' }, 'the first instance saw the grant, but the newest stored row is the withdrawal');
    assert.equal(consentCreates.length, 5);
  } finally { mock.timers.reset(); }
});

test('consent receipts: a receipt whose storage failed is stored on the retry', async () => {
  const { svc, consentCreates } = setup();
  const p = await svc.gate(req('203.0.113.53'), GOOD, false);
  const prisma = (svc as unknown as { prisma: { withOrg: (o: string, f: unknown) => Promise<unknown> } }).prisma;
  const ok = prisma.withOrg;
  prisma.withOrg = async () => { throw new Error('db down'); };
  await assert.rejects(svc.recordConsent(p, receipt('f1'), ipN(0)), /db down/);
  prisma.withOrg = ok;
  assert.deepEqual(await svc.recordConsent(p, receipt('f1'), ipN(1)), { id: 'row1' });
  assert.equal(consentCreates.length, 1);
});
