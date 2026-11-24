import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { LIMITS } from '@sheeptrack/protocol';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { IngestController } from './ingest.controller.js';
import { IngestService } from './ingest.service.js';

const GOOD = 'pk_good';

/** Service over a fake database that knows one project; counts key lookups. */
function setup(limits: Record<string, number> = {}) {
  const lookups: string[] = [];
  const prisma = {
    project: {
      findFirst: async ({ where }: { where: { OR: { publicKey?: string }[] } }) => {
        const key = where.OR[0].publicKey!;
        lookups.push(key);
        if (key !== GOOD) return null;
        return {
          id: 'p1', organizationId: 'o1', allowedOrigins: [], allowedAppIds: [], environmentDefault: 'prod', eventSampleRate: 1, sessionSampleRate: 1,
          replaySampleRate: 1, replayQuotaMonth: null, settings: {}, organization: { status: 'active', plan: { limits } },
        };
      },
    },
  };
  const svc = new IngestService(prisma as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  return { svc, lookups, ctrl: new IngestController(svc) };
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
  assert.equal((await svc.gate(r, GOOD, false)).id, 'p1');
  assert.equal(await status(svc.gate(r, 'pk_nope', false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, undefined, false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, 'sk_private', false)), 'UnauthorizedException');
  assert.equal(await status(svc.gate(r, `pk_${'a'.repeat(98)}`, false)), 'UnauthorizedException', '101 characters');
});

test('ingest guard: wrong keys end in 429 after a burst of 10, per IP', async () => {
  const { svc } = setup();
  const r = req('203.0.113.3');
  const seen: string[] = [];
  for (let i = 0; i < 12; i++) seen.push(await status(svc.gate(r, `pk_wrong${i}`, false)));
  assert.deepEqual(seen.slice(0, 10), Array(10).fill('UnauthorizedException'));
  assert.deepEqual(seen.slice(10), ['TooManyRequestsException', 'TooManyRequestsException']);
  // another client is untouched, and so is a valid key from the blocked one
  assert.equal(await status(svc.gate(req('203.0.113.4'), 'pk_wrong', false)), 'UnauthorizedException');
  assert.equal((await svc.gate(r, GOOD, false)).id, 'p1');
});

test('ingest guard: addresses of one IPv6 /64 share the failure budget, another /64 does not', async () => {
  const { svc } = setup();
  for (let i = 0; i < 10; i++) await status(svc.gate(req(`2001:db8:aa:bb:${i}::${i}`), `pk_w${i}`, false));
  assert.equal(await status(svc.gate(req('2001:db8:aa:bb:ffff:ffff:ffff:ffff'), 'pk_w', false)), 'TooManyRequestsException');
  assert.equal(await status(svc.gate(req('2001:db8:aa:bc::1'), 'pk_w', false)), 'UnauthorizedException');
});

test('ingest guard: random keys cannot force a database lookup per request', async () => {
  const { svc, lookups } = setup();
  const r = req('203.0.113.5');
  for (let i = 0; i < 200; i++) await status(svc.gate(r, `pk_rand${i}`, false));
  assert.ok(lookups.length <= 52, `${lookups.length} lookups for 200 unknown keys`); // anonymous burst of 50 (+ refill during the loop)
  // a proven key is still served from the same address
  assert.equal(await status(svc.gate(r, GOOD, false)), 'TooManyRequestsException' /* anonymous budget gone: first sight of a key */);
  assert.equal((await svc.gate(req('203.0.113.6'), GOOD, false)).id, 'p1');
  assert.equal((await svc.gate(req('203.0.113.6'), GOOD, false)).id, 'p1', 'second request: proven, no anonymous token');
});

test('ingest guard: throttleIp groups IPv6 by /64 and keeps IPv4 apart', () => {
  const { svc } = setup();
  for (let i = 0; i < 400; i++) svc.throttleIp(req(`2001:db8:1:1:${i.toString(16)}::1`)); // burst of 400
  assert.throws(() => svc.throttleIp(req('2001:db8:1:1::abcd')), TooManyRequestsException);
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
  assert.equal((await svc.gate(r, GOOD, true, adm2)).id, 'p1');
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
