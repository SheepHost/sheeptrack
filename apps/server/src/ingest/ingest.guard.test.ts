import { test } from 'node:test';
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
  const consentCreates: unknown[] = [];
  const tx = {
    consentConfig: { findFirst: async () => (opts.consentVersion === undefined ? null : { version: opts.consentVersion, settings: { enabled: true } }) },
    consentLog: { create: async ({ data }: { data: unknown }) => { consentCreates.push(data); return { id: 'c1', ts: new Date() }; } },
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

const reqGet = (ip: string, headers: Record<string, string>) => ({ ip, method: 'GET', headers }) as never;

test('ingest guard: a same-origin GET without Origin is judged on its Referer; a browser that sends Origin keeps that origin', async () => {
  const { svc } = setup({}, { keys: { pk_a: ['https://a.test'], pk_w: ['https://*.w.test'] } });
  const get = (key: string, h: Record<string, string>, n: number) => status(svc.gate(reqGet(`203.0.113.${n}`, h), key, false));
  assert.equal(await get('pk_a', { referer: 'https://a.test/page?x=1#y' }, 60), 'ok');
  assert.equal(await get('pk_a', { referer: 'https://a.test' }, 60), 'ok', 'bare origin');
  assert.equal(await get('pk_a', { referer: 'https://evil.test/https://a.test/' }, 60), 'ForbiddenException', 'listed origin only in the path');
  assert.equal(await get('pk_a', { referer: 'https://a.test.evil.test/' }, 60), 'ForbiddenException');
  assert.equal(await get('pk_a', { referer: 'http://a.test/' }, 60), 'ForbiddenException', 'other scheme');
  assert.equal(await get('pk_a', { referer: 'https://a.test:8443/' }, 60), 'ForbiddenException', 'other port');
  assert.equal(await get('pk_a', { referer: 'not a url' }, 60), 'ForbiddenException');
  assert.equal(await get('pk_a', { referer: 'javascript:alert(1)' }, 60), 'ForbiddenException');
  assert.equal(await get('pk_a', { referer: 'https://a.test/' + 'x'.repeat(3000) }, 60), 'ForbiddenException', 'oversized header');
  assert.equal(await get('pk_a', {}, 60), 'ForbiddenException', 'neither header');
  assert.equal(await get('pk_w', { referer: 'https://shop.w.test/p' }, 60), 'ok', 'wildcard');
  // Origin present: it wins, a matching Referer does not rescue it
  assert.equal(await get('pk_a', { origin: 'https://evil.test', referer: 'https://a.test/' }, 60), 'ForbiddenException');
  assert.equal(await get('pk_a', { origin: 'null', referer: 'https://a.test/' }, 60), 'ForbiddenException', 'sandboxed frame');
  assert.equal(await get('pk_a', { origin: 'https://a.test' }, 60), 'ok');
  // an X-App-Id request (mobile) is judged on the app id only
  assert.equal(await get('pk_a', { 'x-app-id': 'other.app', referer: 'https://a.test/' }, 60), 'ForbiddenException');
  // POST: no Referer fallback
  assert.equal(await status(svc.gate({ ip: '203.0.113.61', method: 'POST', headers: { referer: 'https://a.test/' } } as never, 'pk_a', false)), 'ForbiddenException');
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
