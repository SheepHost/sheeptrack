import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkDns, dnsRecords, txtValue, type DnsResolver } from './dns-check.js';
import { DokployClient, DokployError, errorMessageOf } from './dokploy.js';
import { parseHostname } from './hostname.js';
import { nextCheckDelay } from './custom-domain.service.js';

const OWN = ['analytics.sheeptrack.io', 'ingest.sheeptrack.io'];

test('host names: accepted forms are normalized to lower-case ASCII (punycode for IDN)', () => {
  const ok = (input: string, hostname: string) => assert.deepEqual(parseHostname(input, OWN), { ok: true, hostname }, input);
  ok('stats.example.com', 'stats.example.com');
  ok('  Stats.Example.COM.  ', 'stats.example.com');
  ok('https://stats.example.com/', 'stats.example.com');
  ok('stats.bücher.de', 'stats.xn--bcher-kva.de');
  ok('mesures.café.fr', 'mesures.xn--caf-dma.fr');
  ok('stats.example.co.uk', 'stats.example.co.uk');
  ok('a.b.xn--p1ai', 'a.b.xn--p1ai');
  ok(`${'a'.repeat(63)}.example.com`, `${'a'.repeat(63)}.example.com`);
  // 253 characters exactly: still fine.
  const long = `${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(57)].join('.')}.com`;
  assert.equal(long.length, 253);
  ok(long, long);
});

test('host names: IPs, wildcards, internal names, bare domains, our own names and junk are refused with a reason', () => {
  const no = (input: unknown, reason: string) => assert.deepEqual(parseHostname(input, OWN), { ok: false, reason }, String(input));
  no('', 'empty'); no('   ', 'empty'); no(undefined, 'empty'); no(42, 'empty');
  no('*.example.com', 'wildcard'); no('stats.*.example.com', 'wildcard');
  no('192.168.1.10', 'ip'); no('8.8.8.8', 'ip'); no('[::1]', 'ip'); no('::1', 'ip'); no('https://127.0.0.1/', 'ip');
  no('１２７.０.０.１', 'ip'); // full-width digits normalize to 127.0.0.1
  no('localhost', 'internal'); no('stats.localhost', 'internal'); no('db.internal', 'internal'); no('stats.corp.local', 'internal');
  no('nas.home.arpa', 'internal'); no('stats.app.test', 'internal'); no('router.lan', 'internal');
  no('example.com', 'apex'); no('bücher.de', 'apex');
  no('analytics.sheeptrack.io', 'own'); no('x.analytics.sheeptrack.io', 'own'); no('ingest.sheeptrack.io', 'own');
  no('stats.example.com:8443', 'invalid'); no('https://u:p@stats.example.com', 'invalid'); no('https://stats.example.com:444', 'invalid');
  no('stats.example.com/path', 'invalid'); no('st_ats.example.com', 'invalid'); no('-stats.example.com', 'invalid'); no('stats-.example.com', 'invalid');
  no('stats..example.com', 'invalid'); no('stats.example.123', 'invalid'); no('stats example.com', 'invalid');
  no(`${'a'.repeat(64)}.example.com`, 'too_long');
  const tooLong = `${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(63), 'd'.repeat(58)].join('.')}.com`;
  assert.equal(tooLong.length, 254);
  no(tooLong, 'too_long');
  no('x'.repeat(301), 'too_long');
  no('///', 'invalid'); no('/stats.example.com', 'invalid'); no('stats.example.com/a/', 'invalid');
});

test('host names: trailing slashes go; long runs of slashes, dots or dashes are answered in linear time', () => {
  assert.deepEqual(parseHostname('stats.example.com///'), { ok: true, hostname: 'stats.example.com' });
  assert.deepEqual(parseHostname('https://stats.example.com//'), { ok: true, hostname: 'stats.example.com' });
  // Inputs over 300 characters stop at the length check; within it, and past it, nothing may backtrack.
  for (const [input, reason] of [
    ['/'.repeat(299) + 'a', 'invalid'],
    ['stats.example.com' + '/'.repeat(280), 'ok'],
    ['.'.repeat(299) + 'x', 'too_long'],
    ['-'.repeat(296) + '.com', 'too_long'],
    ['a' + '/'.repeat(50_000), 'too_long'],
    ['.'.repeat(50_000) + 'x', 'too_long'],
    ['https://' + 'a.'.repeat(140) + 'com', 'too_long'],
  ] as const) {
    const t = performance.now();
    const r = parseHostname(input, OWN);
    assert.equal(r.ok ? 'ok' : r.reason, reason, input.slice(0, 40));
    assert.ok(performance.now() - t < 500, `${input.length} characters took ${performance.now() - t} ms`);
  }
});

test('Dokploy error bodies: the text message, cut to 80 characters; never [object Object]', () => {
  assert.equal(errorMessageOf('{"message":"Domain not found","code":"NOT_FOUND"}'), 'Domain not found');
  assert.equal(errorMessageOf(JSON.stringify({ message: 'x'.repeat(200) })), 'x'.repeat(80));
  assert.equal(errorMessageOf('{"message":404}'), '404');
  assert.equal(errorMessageOf('{"message":{"nested":true}}'), '');
  assert.equal(errorMessageOf('{"code":"X"}'), '');
  assert.equal(errorMessageOf('null'), '');
  assert.equal(errorMessageOf('<html>Bad gateway</html>'), '');
  assert.equal(errorMessageOf(''), '');
});

/** A resolver answering from a table; `fail` makes a name fail like an unreachable server. */
function dns(table: Record<string, { cname?: string[]; txt?: string[][]; a?: string[]; aaaa?: string[]; fail?: string }>): DnsResolver {
  const miss = () => Object.assign(new Error('not found'), { code: 'ENOTFOUND' });
  const get = <K extends 'cname' | 'txt' | 'a' | 'aaaa'>(k: K) => async (name: string) => {
    const e = table[name];
    if (e?.fail) throw Object.assign(new Error('dns'), { code: e.fail });
    const v = e?.[k];
    if (!v) throw miss();
    return v as NonNullable<(typeof e)[K]>;
  };
  return { resolveCname: get('cname'), resolveTxt: get('txt'), resolve4: get('a'), resolve6: get('aaaa') };
}

const H = 'stats.example.com', T = 'ingest.sheeptrack.io', TOK = 'tok123';
const TXT = `_sheeptrack-domain.${H}`;

test('DNS check: the records shown to the customer', () => {
  assert.deepEqual(dnsRecords(H, TOK, T), [
    { type: 'CNAME', name: H, value: T },
    { type: 'TXT', name: TXT, value: 'sheeptrack-domain=tok123' },
  ]);
});

test('DNS check: CNAME and TXT right, in any case and with a trailing dot; chunked TXT records are joined', async () => {
  assert.deepEqual(await checkDns(dns({ [H]: { cname: ['Ingest.SheepTrack.io.'] }, [TXT]: { txt: [['other'], ['sheeptrack-dom', 'ain=tok123']] } }), H, TOK, T), { ok: true });
});

test('DNS check: addresses shared with the target pass (CNAME flattening, chains), others are reported with what was found', async () => {
  const base = { [T]: { a: ['203.0.113.7'], aaaa: ['2001:db8::7'] }, [TXT]: { txt: [[txtValue(TOK)]] } };
  assert.deepEqual(await checkDns(dns({ ...base, [H]: { a: ['203.0.113.7'] } }), H, TOK, T), { ok: true });
  assert.deepEqual(await checkDns(dns({ ...base, [H]: { cname: ['cdn.example.net'], aaaa: ['2001:db8::7'] } }), H, TOK, T), { ok: true });
  assert.deepEqual(await checkDns(dns({ ...base, [H]: { cname: ['old-host.example.net'] } }), H, TOK, T), { ok: false, reason: 'cname_elsewhere', detail: 'old-host.example.net', transient: false });
  assert.deepEqual(await checkDns(dns({ ...base, [H]: { a: ['104.16.0.1', '104.16.0.2'] } }), H, TOK, T), { ok: false, reason: 'a_elsewhere', detail: '104.16.0.1, 104.16.0.2', transient: false });
  assert.deepEqual(await checkDns(dns(base), H, TOK, T), { ok: false, reason: 'cname_missing', transient: false });
});

test('DNS check: TXT missing or wrong is reported; the CNAME is checked first', async () => {
  const cname = { [H]: { cname: [T] } };
  assert.deepEqual(await checkDns(dns(cname), H, TOK, T), { ok: false, reason: 'txt_missing', transient: false });
  assert.deepEqual(await checkDns(dns({ ...cname, [TXT]: { txt: [['sheeptrack-domain=other']] } }), H, TOK, T), { ok: false, reason: 'txt_mismatch', detail: 'sheeptrack-domain=other', transient: false });
  assert.equal((await checkDns(dns({ [TXT]: { txt: [[txtValue(TOK)]] } }), H, TOK, T) as { reason: string }).reason, 'cname_missing');
  const huge = 'x'.repeat(500);
  assert.equal(((await checkDns(dns({ ...cname, [TXT]: { txt: [[huge]] } }), H, TOK, T)) as { detail: string }).detail.length, 120);
});

test('DNS check: a resolver failure (timeout, SERVFAIL, refused) is transient, never a wrong answer', async () => {
  for (const code of ['ETIMEOUT', 'ESERVFAIL', 'ECONNREFUSED']) {
    assert.deepEqual(await checkDns(dns({ [H]: { fail: code } }), H, TOK, T), { ok: false, reason: 'dns_timeout', detail: code, transient: true }, code);
    assert.deepEqual(await checkDns(dns({ [H]: { cname: [T] }, [TXT]: { fail: code } }), H, TOK, T), { ok: false, reason: 'dns_timeout', detail: code, transient: true }, `${code} on TXT`);
  }
});

test('check schedule: often while setting up, rarely once active', () => {
  const now = new Date('2026-12-17T12:00:00Z');
  const ago = (h: number) => new Date(now.getTime() - h * 3600_000);
  assert.equal(nextCheckDelay('pending_dns', ago(1), null, now), 5 * 60_000);
  assert.equal(nextCheckDelay('pending_dns', ago(49), null, now), 6 * 3600_000);
  assert.equal(nextCheckDelay('cert_pending', ago(2), ago(0.5), now), 2 * 60_000);
  assert.equal(nextCheckDelay('waiting_operator', ago(5), ago(2), now), 15 * 60_000);
  assert.equal(nextCheckDelay('active', ago(500), ago(400), now), 6 * 3600_000);
  assert.equal(nextCheckDelay('error', ago(1), ago(1), now), 30 * 60_000);
});

/** A local stand-in for Dokploy's API; `handler` decides each answer. Never the real one. */
async function fakeDokploy(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void) {
  const calls: { method: string; url: string; key: string | undefined; body: string }[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { calls.push({ method: req.method!, url: req.url!, key: req.headers['x-api-key'] as string | undefined, body }); handler(req, body, res); });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}
const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

test('Dokploy: ensure creates once (listing first), with HTTPS and Let\'s Encrypt on the compose service; a second ensure reuses it', async () => {
  const domains: { domainId: string; host: string }[] = [];
  const f = await fakeDokploy((req, body, res) => {
    if (req.url!.startsWith('/api/domain.byComposeId?composeId=cmp%201')) return json(res, 200, domains);
    if (req.url === '/api/domain.create') { const b = JSON.parse(body); domains.push({ domainId: 'd1', host: b.host }); return json(res, 200, { domainId: 'd1', ...b }); }
    json(res, 404, { message: 'nope' });
  });
  try {
    const c = new DokployClient({ url: f.url, apiKey: 'k', target: { kind: 'compose', composeId: 'cmp 1', serviceName: 'app' }, port: 3000 });
    assert.equal(await c.ensure(H), 'd1');
    assert.equal(await c.ensure(H), 'd1');
    const creates = f.calls.filter((x) => x.url === '/api/domain.create');
    assert.equal(creates.length, 1);
    assert.deepEqual(JSON.parse(creates[0].body), { host: H, path: '/', port: 3000, https: true, certificateType: 'letsencrypt', composeId: 'cmp 1', serviceName: 'app', domainType: 'compose' });
    assert.ok(f.calls.every((x) => x.key === 'k'), 'every call carries the API key');
    assert.equal(c.needsRedeploy, true);
  } finally { await f.close(); }
});

test('Dokploy: an application target; create without an id in the answer is found by listing; remove deletes by host and accepts 404', async () => {
  const domains: { domainId: string; host: string }[] = [{ domainId: 'manual', host: 'Other.example.com' }];
  const f = await fakeDokploy((req, body, res) => {
    if (req.url!.startsWith('/api/domain.byApplicationId?applicationId=app1')) return json(res, 200, domains);
    if (req.url === '/api/domain.create') { domains.push({ domainId: 'd2', host: JSON.parse(body).host }); return json(res, 200, {}); }
    if (req.url === '/api/domain.delete') { const id = JSON.parse(body).domainId; const i = domains.findIndex((d) => d.domainId === id); if (i < 0) return json(res, 404, { message: 'Domain not found' }); domains.splice(i, 1); return json(res, 200, {}); }
    json(res, 404, {});
  });
  try {
    const c = new DokployClient({ url: f.url, apiKey: 'k', target: { kind: 'application', applicationId: 'app1' }, port: 3000 });
    assert.equal(c.needsRedeploy, false);
    assert.equal(await c.ensure(H), 'd2');
    assert.deepEqual(JSON.parse(f.calls.find((x) => x.url === '/api/domain.create')!.body).applicationId, 'app1');
    await c.remove('other.example.com'); // added by hand in Dokploy: found by host
    assert.deepEqual(domains.map((d) => d.host), [H]);
    await c.remove('gone.example.com', 'stale-id'); // stale id: 404 is the state wanted
    // A stored id wins over the host: an entry of the same name with another id (a live domain's) is left alone.
    domains.push({ domainId: 'live', host: 'twin.example.com' }, { domainId: 'old', host: 'twin.example.com' });
    await c.remove('twin.example.com', 'old');
    assert.deepEqual(domains.filter((d) => d.host === 'twin.example.com').map((d) => d.domainId), ['live']);
    await c.redeploy(); // nothing for an application
    assert.ok(!f.calls.some((x) => x.url.includes('redeploy')));
  } finally { await f.close(); }
});

test('Dokploy: a 500, a refused key, a non-JSON answer and a dead server are DokployErrors with a reason', async () => {
  let mode = 500;
  const f = await fakeDokploy((_req, _b, res) => {
    if (mode === 0) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>login</html>'); }
    json(res, mode, { code: 'X', message: mode === 401 ? 'Unauthorized' : 'Internal server error' });
  });
  const c = new DokployClient({ url: f.url, apiKey: 'bad', target: { kind: 'application', applicationId: 'a' }, port: 3000 });
  const fails = async (reason: string, detail: RegExp) => assert.rejects(c.ensure(H), (e: unknown) => e instanceof DokployError && e.reason === reason && detail.test(e.detail));
  try {
    await fails('dokploy_rejected', /^HTTP 500: Internal server error$/);
    mode = 401; await fails('dokploy_rejected', /^HTTP 401: Unauthorized$/);
    mode = 0; await fails('dokploy_rejected', /not JSON/);
  } finally { await f.close(); }
  const free = createServer();
  await new Promise<void>((r) => free.listen(0, '127.0.0.1', r));
  const port = (free.address() as AddressInfo).port;
  await new Promise<void>((r) => free.close(() => r()));
  const dead = new DokployClient({ url: `http://127.0.0.1:${port}`, apiKey: 'k', target: { kind: 'application', applicationId: 'a' }, port: 3000 });
  await assert.rejects(dead.ensure(H), (e: unknown) => e instanceof DokployError && e.reason === 'dokploy_unreachable' && /ECONNREFUSED/.test(e.detail));
});

test('Dokploy: an answer that never comes times out (10 s), as dokploy_unreachable', async () => {
  const hang = (async (_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(Object.assign(new Error('timeout'), { name: 'TimeoutError' }))))) as unknown as typeof fetch;
  const c = new DokployClient({ url: 'http://dokploy.internal:3000', apiKey: 'k', target: { kind: 'application', applicationId: 'a' }, port: 3000 }, hang);
  const t0 = Date.now();
  await assert.rejects(c.list(), (e: unknown) => e instanceof DokployError && e.reason === 'dokploy_unreachable' && /no answer within 10 s/.test(e.detail));
  assert.ok(Date.now() - t0 >= 9_500 && Date.now() - t0 < 15_000);
});

test('Dokploy: redirects are not followed (the API key never travels to another host)', async () => {
  const f = await fakeDokploy((_req, _b, res) => { res.writeHead(302, { location: 'http://evil.example.com/' }); res.end(); });
  try {
    const c = new DokployClient({ url: f.url, apiKey: 'k', target: { kind: 'application', applicationId: 'a' }, port: 3000 });
    await assert.rejects(c.list(), (e: unknown) => e instanceof DokployError && /HTTP 302/.test(e.detail));
    assert.equal(f.calls.length, 1);
  } finally { await f.close(); }
});
