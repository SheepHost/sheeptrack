// Custom tracking domains against the real stack: module gate, roles, tenant isolation, host-name validation, the DNS/Dokploy/certificate
// state machine (DNS answers and Dokploy are local stand-ins), host routing with real Host headers, the grace period and the operator screens.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { domainToASCII } from 'node:url';
import { gzipSync } from 'node:zlib';
import { Client, grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js'; // first: it sets the environment the config reads
import { config } from '@sheeptrack/server/config.js';
import { TXT_PREFIX, txtValue, type DnsResolver } from '../custom-domain/dns-check.js';
import { DokployClient } from '../custom-domain/dokploy.js';
import { CustomDomainService, type ProbeResult } from '../custom-domain/custom-domain.service.js';

const run = randomUUID().slice(0, 8);
const OPERATOR_EMAIL = `cd-operator-${run}@e2e.test`;
// A public-looking CNAME target (the dev PUBLIC_URL is localhost): set before the app starts, which reads it for the host routing.
config.customDomain.cnameTarget = `ingest-${run}.sheeptrack-e2e.io`;
const TARGET = config.customDomain.cnameTarget;
const dom = (label: string) => `${label}-${run}.acme-e2e.com`;

let h: Harness;
let svc: CustomDomainService;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let operator: Client;
let pA: { id: string; publicKey: string };
let pA2: { id: string; publicKey: string };
let pB: { id: string; publicKey: string };
const denied = new Set<string>();
/** DNS as the customer set it up: host name -> CNAME target, and the TXT values. */
const cnames = new Map<string, string>();
const txts = new Map<string, string>();
let probe: (hostname: string, id: string) => Promise<ProbeResult>;

const url = (projectId: string, path = '') => `/api/v1/projects/${projectId}/custom-domains${path}`;
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

const fakeDns: DnsResolver = {
  resolveCname: async (n) => { const c = cnames.get(n); if (!c) throw Object.assign(new Error('nf'), { code: 'ENODATA' }); if (c === 'TIMEOUT') throw Object.assign(new Error('t'), { code: 'ETIMEOUT' }); return [c]; },
  resolveTxt: async (n) => { const t = txts.get(n); if (!t) throw Object.assign(new Error('nf'), { code: 'ENOTFOUND' }); return [[t]]; },
  resolve4: async () => { throw Object.assign(new Error('nf'), { code: 'ENODATA' }); },
  resolve6: async () => { throw Object.assign(new Error('nf'), { code: 'ENODATA' }); },
};

/** Sends a request to the app with a chosen Host header (fetch cannot set it). */
function hostReq(host: string, method: string, path: string, body?: Buffer | string, headers: Record<string, string> = {}) {
  const { port } = new URL(h.base);
  return new Promise<{ status: number; text: string; json: any; setCookie: string[] | undefined }>((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { host, ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c));
      res.on('end', () => { let json; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({ status: res.statusCode!, text, json, setCookie: res.headers['set-cookie'] }); });
    });
    r.on('error', reject);
    r.end(body);
  });
}
/** The real end-to-end probe, through this very server: what https://<host>/.well-known/sheeptrack-domain would answer. */
const throughServer = async (hostname: string, id: string): Promise<ProbeResult> => {
  const r = await hostReq(hostname, 'GET', '/.well-known/sheeptrack-domain');
  return r.status === 200 && r.json?.id === id ? { ok: true } : { ok: false, detail: `HTTP ${r.status}` };
};
const events = (key: string, name = 'pageview') => JSON.stringify({ api_key: key, batch: [{ name, distinct_id: 'u1', session_id: randomUUID(), ts: new Date().toISOString(), props: {} }] });
const ingest = (host: string, key: string, origin = 'https://www.acme-e2e.com') => hostReq(host, 'POST', '/i/v1/events', events(key), { origin, 'content-type': 'text/plain' });

/** Puts the records the dashboard shows into the fake DNS. */
function setDns(d: { hostname: string; records: { type: string; name: string; value: string }[] }) {
  for (const r of d.records) (r.type === 'CNAME' ? cnames : txts).set(r.name, r.value);
}
async function addDomain(c: Client, projectId: string, hostname: string) {
  const r = await c.req('POST', url(projectId), { hostname });
  assert.equal(r.status, 201, r.text);
  return r.json;
}
/** Runs a check now, bypassing the 10 s cool-down of the route. */
const checkNow = async (orgId: string, id: string) => { await q('UPDATE custom_domains SET last_checked_at = NULL WHERE id = $1', [id]); return svc.check(orgId, id, { manual: true }); };

before(async () => {
  config.operatorEmails.push(OPERATOR_EMAIL); // the config was read at import, before this file could set OPERATOR_EMAILS
  h = await start();
  await grantModules(h, (orgId) => !denied.has(orgId));
  svc = h.app.get(CustomDomainService, { strict: false });
  svc.resolver = fakeDns;
  svc.probe = (hn, id) => probe(hn, id);
  A = await signup(h.base, 'cd-a');
  B = await signup(h.base, 'cd-b');
  const origins = { allowedOrigins: ['https://www.acme-e2e.com'] };
  pA = (await A.client.req('POST', '/api/v1/projects', { name: 'cd-a', ...origins })).json;
  pA2 = (await A.client.req('POST', '/api/v1/projects', { name: 'cd-a2', ...origins })).json;
  pB = (await B.client.req('POST', '/api/v1/projects', { name: 'cd-b', ...origins })).json;
  for (const p of [pA, pA2, pB]) await q('UPDATE projects SET allowed_origins = $2 WHERE id = $1', [p.id, origins.allowedOrigins]);
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR_EMAIL, password: 'correct horse battery', organizationName: `cd-op-${run}` })).status, 201);
  await q('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR_EMAIL]);
});
beforeEach(() => { svc.dokploy = undefined; probe = async () => ({ ok: false, detail: 'ECONNREFUSED' }); denied.clear(); });
after(async () => {
  await q('DELETE FROM custom_domains WHERE hostname LIKE $1', [`%-${run}.acme-e2e.com`]).catch(() => undefined);
  await h?.close();
});

test('without the module: adding and checking answer 402, reading stays open (with moduleActive false)', async () => {
  denied.add(A.orgId);
  const add = await A.client.req('POST', url(pA.id), { hostname: dom('nomod') });
  assert.equal(add.status, 402);
  assert.equal(add.json.error, 'module_required');
  assert.equal(add.json.module, 'custom_domain');
  assert.equal((await A.client.req('POST', url(pA.id, `/${randomUUID()}/check`))).status, 402);
  const get = await A.client.req('GET', url(pA.id));
  assert.equal(get.status, 200);
  assert.equal(get.json.moduleActive, false);
  assert.deepEqual(get.json.domains, []);
  assert.equal(get.json.target, TARGET);
  assert.equal(get.json.mode, 'manual');
});

test('roles and tenants: a viewer reads but cannot write (403), another organization gets 404', async () => {
  const d = await addDomain(A.client, pA.id, dom('roles'));
  const V = await signup(h.base, 'cd-viewer');
  await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  assert.ok((await V.client.req('POST', '/api/v1/me/switch-org', { organizationId: A.orgId })).status < 300);
  assert.equal((await V.client.req('GET', url(pA.id))).status, 200);
  assert.equal((await V.client.req('POST', url(pA.id), { hostname: dom('viewer') })).status, 403);
  assert.equal((await V.client.req('POST', url(pA.id, `/${d.id}/check`))).status, 403);
  assert.equal((await V.client.req('DELETE', url(pA.id, `/${d.id}`))).status, 403);
  assert.equal((await B.client.req('GET', url(pA.id))).status, 404);
  assert.equal((await B.client.req('POST', url(pA.id), { hostname: dom('foreign') })).status, 404);
  assert.equal((await B.client.req('DELETE', url(pA.id, `/${d.id}`))).status, 404);
  // A's domain id under B's own project: not found either (RLS and the project filter).
  assert.equal((await B.client.req('POST', url(pB.id, `/${d.id}/check`))).status, 404);
  assert.equal((await B.client.req('DELETE', url(pB.id, `/${d.id}`))).status, 404);
  // Under another project of the same organization: not found.
  assert.equal((await A.client.req('DELETE', url(pA2.id, `/${d.id}`))).status, 404);
  assert.equal((await A.client.req('DELETE', url(pA.id, `/${d.id}`))).status, 200);
});

test('host names: invalid ones are refused with a reason; duplicates 409; at most 5 per project', async () => {
  for (const [hostname, reason] of [['192.168.0.1', 'hostname_ip'], ['*.acme-e2e.com', 'hostname_wildcard'], ['localhost', 'hostname_internal'], ['db.internal', 'hostname_internal'],
    ['acme-e2e.com', 'hostname_apex'], [`x.${TARGET}`, 'hostname_own'], [TARGET, 'hostname_own'], [new URL(config.publicUrl).hostname, 'hostname_internal'], ['st_ats.acme.com', 'hostname_invalid'], ['', 'hostname_empty'], [`${'a'.repeat(64)}.acme.com`, 'hostname_too_long']]) {
    const r = await A.client.req('POST', url(pA.id), { hostname });
    assert.equal(r.status, 400, hostname);
    if (hostname) assert.equal(r.json.reason, reason, hostname);
  }
  assert.equal((await A.client.req('POST', url(pA.id), { hostname: 5 })).status, 400);
  const idn = await addDomain(A.client, pA.id, `mesures-${run}.café-e2e.com`);
  assert.equal(idn.hostname, domainToASCII(`mesures-${run}.café-e2e.com`));
  assert.match(idn.hostname, /^mesures-[0-9a-f]{8}\.xn--caf-e2e-[a-z0-9]+\.com$/);
  assert.equal(idn.displayName, `mesures-${run}.café-e2e.com`);
  assert.equal((await A.client.req('POST', url(pA.id), { hostname: `MESURES-${run}.café-e2e.com.` })).status, 409, 'same name, other spelling');
  for (let i = 2; i <= 5; i++) await addDomain(A.client, pA.id, dom(`many${i}`));
  const sixth = await A.client.req('POST', url(pA.id), { hostname: dom('many6') });
  assert.equal(sixth.status, 400);
  assert.equal(sixth.json.reason, 'too_many');
  for (const d of (await A.client.req('GET', url(pA.id))).json.domains) assert.equal((await A.client.req('DELETE', url(pA.id, `/${d.id}`))).status, 200);
});

test('manual mode: DNS reasons one after the other, verification, waiting for the operator, operator activation, then routing', async () => {
  const hostname = dom('manual');
  const d = await addDomain(A.client, pA.id, hostname);
  assert.equal(d.status, 'pending_dns');
  assert.equal(d.lastError, 'cname_missing');
  assert.deepEqual(d.records, [{ type: 'CNAME', name: hostname, value: TARGET }, { type: 'TXT', name: `${TXT_PREFIX}${hostname}`, value: d.records[1].value }]);
  // Before verification the host is not closed: no squatting by registering a name.
  // (with a built dashboard the SPA fallback answers 200 with its HTML: what matters is that the domain's proof is not served)
  assert.ok(!(await hostReq(hostname, 'GET', '/.well-known/sheeptrack-domain')).text.includes(d.id));

  cnames.set(hostname, 'elsewhere.example.net');
  let r = await checkNow(A.orgId, d.id);
  assert.deepEqual([r.status, r.lastError, r.lastErrorDetail], ['pending_dns', 'cname_elsewhere', 'elsewhere.example.net']);
  cnames.set(hostname, `${TARGET}.`);
  r = await checkNow(A.orgId, d.id);
  assert.deepEqual([r.status, r.lastError], ['pending_dns', 'txt_missing']);
  txts.set(`${TXT_PREFIX}${hostname}`, txtValue('wrong'));
  r = await checkNow(A.orgId, d.id);
  assert.deepEqual([r.status, r.lastError], ['pending_dns', 'txt_mismatch']);
  cnames.set(hostname, 'TIMEOUT');
  r = await checkNow(A.orgId, d.id);
  assert.deepEqual([r.status, r.lastError, r.verifiedAt], ['pending_dns', 'dns_timeout', null]);
  setDns(d);
  r = await checkNow(A.orgId, d.id);
  assert.equal(r.status, 'waiting_operator');
  assert.equal(r.lastError, 'https_failed');
  assert.ok(r.verifiedAt);

  // Verified: the host now serves only ingestion and the SDK.
  const ok = await ingest(hostname, pA.publicKey);
  assert.equal(ok.status, 202, ok.text);
  assert.equal((await hostReq(hostname, 'GET', '/login', undefined, { accept: 'text/html' })).status, 404);

  // Operator screen: the domain waits there; an ordinary user cannot see it.
  assert.equal((await A.client.req('GET', '/api/v1/operator/custom-domains')).status, 403);
  const list = await operator.req('GET', '/api/v1/operator/custom-domains');
  assert.equal(list.status, 200);
  const row = list.json.domains.find((x: { id: string }) => x.id === d.id);
  assert.deepEqual([row.status, row.projectName, list.json.mode], ['waiting_operator', 'cd-a', 'manual']);
  assert.equal((await A.client.req('POST', `/api/v1/operator/custom-domains/${d.id}/activate`)).status, 403);
  assert.equal((await operator.req('POST', `/api/v1/operator/custom-domains/${d.id}/activate`)).status, 200);
  assert.equal((await A.client.req('GET', url(pA.id))).json.domains.find((x: { id: string }) => x.id === d.id).status, 'active');
  const audit = await q(`SELECT action FROM audit_log WHERE organization_id = $1 AND target = $2 ORDER BY ts`, [A.orgId, d.id]);
  assert.deepEqual(audit.rows.map((x) => x.action), ['custom_domain.add', 'custom_domain.activate']);
  assert.equal((await q(`SELECT count(*)::int AS n FROM operator_audit_log WHERE action = 'custom_domain.activate' AND target = $1`, [d.id])).rows[0].n, 1, 'operator journal');

  // The install snippet now points the SDK at the custom host; llms.txt and the dashboard stay on the instance.
  const snip = await A.client.req('GET', `/api/v1/projects/${pA.id}/snippet`);
  assert.equal(snip.json.host, `https://${hostname}`);
  assert.equal(snip.json.instanceHost, config.publicUrl);
  assert.match(snip.json.script, new RegExp(`src="https://${hostname.replace(/\./g, '\\.')}/sdk/sheeptrack.js"`));
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pA2.id}/snippet`)).json.host, config.publicUrl, 'other projects unchanged');

  // Removing it: the host stays closed (tombstone), ingestion included; the snippet goes back to the instance.
  assert.equal((await A.client.req('DELETE', url(pA.id, `/${d.id}`))).status, 200);
  assert.equal((await ingest(hostname, pA.publicKey)).status, 404);
  assert.equal((await hostReq(hostname, 'GET', '/login')).status, 404);
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pA.id}/snippet`)).json.host, config.publicUrl);
  assert.deepEqual((await A.client.req('GET', url(pA.id))).json.domains, []);
  // The operator forgets it once gone from the proxy: the name is free again.
  const tomb = (await operator.req('GET', '/api/v1/operator/custom-domains')).json.domains.find((x: { id: string }) => x.id === d.id);
  assert.equal(tomb.status, 'removed');
  // Refused while the host still reaches the instance (the proxy still routes it).
  probe = throughServer;
  assert.equal((await operator.req('POST', `/api/v1/operator/custom-domains/${d.id}/forget`)).json.reason, 'still_routed');
  probe = async () => ({ ok: false, detail: 'ECONNREFUSED' });
  assert.equal((await operator.req('POST', `/api/v1/operator/custom-domains/${d.id}/forget`)).status, 200);
  assert.equal((await q('SELECT count(*)::int AS n FROM custom_domains WHERE id = $1', [d.id])).rows[0].n, 0);
});

test('routing on a verified host: the project binding, other keys refused, no dashboard, no cookies; allowed origins still apply', async () => {
  const hostname = dom('route');
  const d = await addDomain(A.client, pA.id, hostname);
  setDns(d);
  await checkNow(A.orgId, d.id);
  for (const host of [hostname, hostname.toUpperCase(), `${hostname}.`, `${hostname}:443`]) {
    const r = await ingest(host, pA.publicKey);
    assert.equal(r.status, 202, `${host}: ${r.text}`);
    assert.equal(r.setCookie, undefined);
  }
  const gz = await hostReq(hostname, 'POST', '/i/v1/events', gzipSync(events(pA.publicKey)), { origin: 'https://www.acme-e2e.com', 'content-type': 'text/plain' });
  assert.equal(gz.status, 202, 'gzip bodies');
  const other = await ingest(hostname, pA2.publicKey);
  assert.deepEqual([other.status, other.json?.message], [403, 'This domain belongs to another project']);
  assert.equal((await ingest(hostname, pB.publicKey)).status, 403, 'another organization\'s key');
  assert.equal((await hostReq(hostname, 'POST', `/i/v1/events?key=${pA2.publicKey}`, JSON.stringify({ batch: [] }), { origin: 'https://www.acme-e2e.com' })).status, 403, 'key in the query');
  assert.equal((await hostReq(hostname, 'GET', `/i/v1/config?key=${pA2.publicKey}`, undefined, { origin: 'https://www.acme-e2e.com' })).status, 403);
  assert.equal((await hostReq(hostname, 'GET', `/i/v1/config?key=${pA.publicKey}`, undefined, { origin: 'https://www.acme-e2e.com' })).status, 200);
  assert.equal((await ingest(hostname, pA.publicKey, 'https://evil.example.com')).status, 403, 'origins still checked');
  // The same keys keep working on the instance host.
  assert.equal((await ingest(new URL(h.base).host, pA2.publicKey)).status, 202);
  const doc = await hostReq(hostname, 'GET', `/i/v1/doctor?key=${pA2.publicKey}`);
  assert.equal(doc.json.checks[0].id, 'domain');
  assert.equal(doc.json.checks.length, 1, 'nothing about the other project');
  assert.equal((await hostReq(hostname, 'GET', `/i/v1/doctor?key=${pA.publicKey}`)).json.checks[0].id, 'key');

  for (const path of ['/', '/login', '/api/v1/auth/me', '/api/v1/projects', '/mcp', '/api/docs', '/api/v1/openapi.json', '/player/', '/healthz', '/metrics', '/llms.txt', '/share/x']) {
    const r = await hostReq(hostname, 'GET', path, undefined, { accept: 'text/html', cookie: 'st_session=abc' });
    assert.equal(r.status, 404, path);
    assert.equal(r.setCookie, undefined, path);
  }
  const login = await hostReq(hostname, 'POST', '/api/v1/auth/login', JSON.stringify({ email: A.email, password: 'correct horse battery' }), { 'content-type': 'application/json' });
  assert.equal(login.status, 404);
  assert.equal(login.setCookie, undefined);
  const sdk = await hostReq(hostname, 'GET', '/sdk/sheeptrack.js');
  assert.ok([200, 404].includes(sdk.status), 'SDK path reaches the static files (404 only when the SDK is not built)');
  assert.notEqual(sdk.text, 'Not found');
  await A.client.req('DELETE', url(pA.id, `/${d.id}`));
});

test('grace period: the module lost keeps the domain working 30 days (banner date), then ingestion answers 402; the module back clears it', async () => {
  const hostname = dom('grace');
  const d = await addDomain(A.client, pA.id, hostname);
  setDns(d);
  await checkNow(A.orgId, d.id);
  denied.add(A.orgId);
  await svc.runJob();
  const lost = (await q('SELECT module_lost_at FROM custom_domains WHERE id = $1', [d.id])).rows[0].module_lost_at as Date;
  assert.ok(lost);
  const view = (await A.client.req('GET', url(pA.id))).json;
  assert.equal(view.moduleActive, false);
  assert.equal(new Date(view.graceEndsAt).getTime(), lost.getTime() + 30 * 86_400_000);
  assert.equal((await ingest(hostname, pA.publicKey)).status, 202, 'inside the grace period');
  await svc.runJob();
  assert.equal(((await q('SELECT module_lost_at FROM custom_domains WHERE id = $1', [d.id])).rows[0].module_lost_at as Date).getTime(), lost.getTime(), 'the start date never moves');

  await q(`UPDATE custom_domains SET module_lost_at = now() - interval '29 days 23 hours' WHERE id = $1`, [d.id]);
  await svc.refresh();
  assert.equal((await ingest(hostname, pA.publicKey)).status, 202, 'last day');
  await q(`UPDATE custom_domains SET module_lost_at = now() - interval '30 days 1 hour' WHERE id = $1`, [d.id]);
  await svc.refresh();
  const off = await ingest(hostname, pA.publicKey);
  assert.deepEqual([off.status, off.json?.error, off.json?.module], [402, 'module_required', 'custom_domain']);
  assert.equal((await hostReq(hostname, 'GET', '/login')).status, 404, 'still closed to everything else');
  assert.equal((await A.client.req('GET', `/api/v1/projects/${pA.id}/snippet`)).json.host, config.publicUrl, 'snippet back on the instance');
  const doc = await hostReq(hostname, 'GET', `/i/v1/doctor?key=${pA.publicKey}`);
  assert.ok(doc.json.checks.some((c: { id: string; ok: boolean }) => c.id === 'domain' && !c.ok));
  // Without the module the check cannot verify new names either.
  const other = await addDomain(A.client, pA.id, dom('grace2')).catch(() => null);
  assert.equal(other, null, 'adding needs the module (402)');

  denied.delete(A.orgId);
  await svc.runJob();
  assert.equal((await q('SELECT module_lost_at FROM custom_domains WHERE id = $1', [d.id])).rows[0].module_lost_at, null);
  assert.equal((await ingest(hostname, pA.publicKey)).status, 202);
  await A.client.req('DELETE', url(pA.id, `/${d.id}`));
});

/** A local stand-in for Dokploy's API, recording the calls. `fail` makes every call answer that status. */
async function fakeDokploy() {
  const domains: { domainId: string; host: string }[] = [];
  const calls: string[] = [];
  const state = { fail: 0, delayMs: 0 };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', async () => {
      calls.push(`${req.method} ${req.url!.split('?')[0]}`);
      if (state.delayMs) await new Promise((r) => setTimeout(r, state.delayMs));
      const send = (s: number, b: unknown) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (req.headers['x-api-key'] !== 'test-key') return send(401, { message: 'Unauthorized' });
      if (state.fail) return send(state.fail, { message: 'Internal server error' });
      if (req.url!.startsWith('/api/domain.byComposeId')) return send(200, domains);
      if (req.url === '/api/domain.create') { const id = randomUUID(); domains.push({ domainId: id, host: JSON.parse(body).host }); return send(200, { domainId: id }); }
      if (req.url === '/api/domain.delete') { const i = domains.findIndex((x) => x.domainId === JSON.parse(body).domainId); if (i < 0) return send(404, { message: 'not found' }); domains.splice(i, 1); return send(200, {}); }
      if (req.url === '/api/compose.redeploy') return send(200, {});
      send(404, {});
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const client = new DokployClient({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, apiKey: 'test-key', target: { kind: 'compose', composeId: 'cmp', serviceName: 'app' }, port: 3000 });
  return { client, domains, calls, state, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

test('Dokploy mode: one registration even for concurrent checks, an outage reported then retried, the certificate probe, removal from Dokploy', async () => {
  const f = await fakeDokploy();
  svc.dokploy = f.client;
  try {
    const hostname = dom('dokploy');
    const d = await addDomain(A.client, pA.id, hostname);
    assert.equal((await A.client.req('GET', url(pA.id))).json.mode, 'dokploy');
    setDns(d);
    // Dokploy down: verified, but the registration fails with the reason; the host already routes.
    f.state.fail = 500;
    let r = await checkNow(A.orgId, d.id);
    assert.deepEqual([r.status, r.lastError, r.lastErrorDetail], ['error', 'dokploy_rejected', 'HTTP 500: Internal server error']);
    assert.ok(r.verifiedAt);
    assert.equal((await ingest(hostname, pA.publicKey)).status, 202);
    // Back up; two checks at once (job and a click): one domain.create.
    f.state.fail = 0;
    f.state.delayMs = 150;
    await q('UPDATE custom_domains SET last_checked_at = NULL WHERE id = $1', [d.id]);
    const [x, y] = await Promise.all([svc.check(A.orgId, d.id, { manual: true }), svc.check(A.orgId, d.id, { manual: false })]);
    f.state.delayMs = 0;
    assert.equal(f.calls.filter((c) => c === 'POST /api/domain.create').length, 1);
    assert.deepEqual(f.domains.map((x) => x.host), [hostname]);
    assert.ok([x.status, y.status].includes('cert_pending'));
    r = await A.client.req('GET', url(pA.id)).then((g) => g.json.domains.find((x: { id: string }) => x.id === d.id));
    assert.deepEqual([r.status, r.lastError], ['cert_pending', 'https_failed']);
    assert.equal((await A.client.req('GET', url(pA.id))).json.needsRedeploy, true);
    // The certificate is there: the real probe, through this server with the domain's Host, turns it active.
    probe = throughServer;
    r = await checkNow(A.orgId, d.id);
    assert.equal(r.status, 'active', JSON.stringify(r));
    assert.ok(r.activatedAt);
    // A later DNS change is reported; the host keeps routing; DNS back = active again (probe passes).
    cnames.set(hostname, 'moved.example.net');
    r = await checkNow(A.orgId, d.id);
    assert.deepEqual([r.status, r.lastError], ['error', 'cname_elsewhere']);
    assert.equal((await ingest(hostname, pA.publicKey)).status, 202);
    setDns(d);
    assert.equal((await checkNow(A.orgId, d.id)).status, 'active');
    // A resolver timeout on an active domain changes nothing.
    cnames.set(hostname, 'TIMEOUT');
    assert.equal((await checkNow(A.orgId, d.id)).status, 'active');
    setDns(d);
    // Operator: redeploy for a compose target.
    assert.equal((await operator.req('POST', '/api/v1/operator/custom-domains/redeploy')).status, 202);
    assert.ok(f.calls.includes('POST /api/compose.redeploy'));
    // Removal while Dokploy is down: the job retries it; the host is closed meanwhile.
    f.state.fail = 503;
    assert.equal((await A.client.req('DELETE', url(pA.id, `/${d.id}`))).status, 200);
    assert.equal((await ingest(hostname, pA.publicKey)).status, 404);
    assert.equal(f.domains.length, 1);
    assert.equal((await operator.req('POST', `/api/v1/operator/custom-domains/${d.id}/forget`)).json.reason, 'still_in_dokploy');
    f.state.fail = 0;
    await svc.runJob();
    assert.deepEqual(f.domains, []);
    assert.equal((await q('SELECT dokploy_domain_id FROM custom_domains WHERE id = $1', [d.id])).rows[0].dokploy_domain_id, null);
    assert.equal((await ingest(hostname, pA.publicKey)).status, 404, 'tombstone keeps the host closed');
    // 30 days later the tombstone goes, but only once the host no longer reaches the instance (a compose keeps it until a redeploy).
    await q(`UPDATE custom_domains SET removed_at = now() - interval '31 days' WHERE id = $1`, [d.id]);
    await svc.runJob();
    assert.equal((await q('SELECT count(*)::int AS n FROM custom_domains WHERE id = $1', [d.id])).rows[0].n, 1, 'still routed here: kept');
    assert.equal((await hostReq(hostname, 'GET', '/login')).status, 404);
    probe = async () => ({ ok: false, detail: 'ECONNREFUSED' });
    await svc.runJob();
    assert.equal((await q('SELECT count(*)::int AS n FROM custom_domains WHERE id = $1', [d.id])).rows[0].n, 0);
  } finally {
    svc.dokploy = undefined;
    await f.close();
  }
});

test('Dokploy mode: an old tombstone never deletes the route of a live domain of the same name; the operator releases a stale verified claim', async () => {
  const f = await fakeDokploy();
  svc.dokploy = f.client;
  try {
    const hostname = dom('reuse');
    const old = await addDomain(A.client, pA.id, hostname);
    setDns(old);
    await checkNow(A.orgId, old.id);
    const entry = f.domains[0].domainId;
    // Removed while Dokploy is down: the tombstone still holds the Dokploy entry.
    f.state.fail = 503;
    await A.client.req('DELETE', url(pA.id, `/${old.id}`));
    f.state.fail = 0;
    // The same name, added again to another project before the job ran: the existing entry is reused.
    const again = await addDomain(A.client, pA2.id, hostname);
    setDns(again);
    assert.equal((await checkNow(A.orgId, again.id)).status, 'cert_pending');
    assert.equal(f.calls.filter((c) => c === 'POST /api/domain.create').length, 1);
    assert.equal((await q('SELECT dokploy_domain_id FROM custom_domains WHERE id = $1', [again.id])).rows[0].dokploy_domain_id, entry);
    await svc.runJob();
    assert.deepEqual(f.domains.map((x) => x.domainId), [entry], 'the live domain keeps its route');
    assert.equal((await q('SELECT dokploy_domain_id FROM custom_domains WHERE id = $1', [old.id])).rows[0].dokploy_domain_id, null, 'the tombstone lets go of it');

    // The DNS moves away: the verified claim stays (error) and blocks the name, until the operator releases it.
    cnames.set(hostname, 'elsewhere.example.net');
    assert.deepEqual([(await checkNow(A.orgId, again.id)).status], ['error']);
    const claim = await addDomain(B.client, pB.id, hostname);
    assert.equal(claim.lastError, 'hostname_taken');
    assert.equal((await A.client.req('POST', `/api/v1/operator/custom-domains/${again.id}/forget`)).status, 403, 'operators only');
    const rel = await operator.req('POST', `/api/v1/operator/custom-domains/${again.id}/forget`);
    assert.deepEqual([rel.status, rel.json.released], [200, true]);
    assert.deepEqual(f.domains, [], 'out of Dokploy');
    assert.equal((await q('SELECT status FROM custom_domains WHERE id = $1', [again.id])).rows[0].status, 'removed');
    assert.equal((await q(`SELECT count(*)::int AS n FROM operator_audit_log WHERE action = 'custom_domain.release' AND target = $1`, [again.id])).rows[0].n, 1);
    setDns(claim);
    assert.equal((await checkNow(B.orgId, claim.id)).status, 'cert_pending', 'the real owner verifies the name now');
    await B.client.req('DELETE', url(pB.id, `/${claim.id}`));
  } finally {
    svc.dokploy = undefined;
    await f.close();
  }
});

test('ownership: a pending claim by another organization blocks nobody; once verified, the name is taken for others', async () => {
  const hostname = dom('owner');
  const squat = await addDomain(B.client, pB.id, hostname); // B registers A's name first, never verifies
  const d = await addDomain(A.client, pA.id, hostname);
  setDns(d);
  assert.equal((await checkNow(A.orgId, d.id)).status, 'waiting_operator');
  // B's DNS check now finds A's TXT value, not B's: never verified.
  const b = await checkNow(B.orgId, squat.id);
  assert.deepEqual([b.status, b.lastError], ['pending_dns', 'txt_mismatch']);
  // Even with B's own TXT value (both records present), the unique index keeps one owner.
  txts.set(`${TXT_PREFIX}${hostname}`, squat.records[1].value);
  const b2 = await checkNow(B.orgId, squat.id);
  assert.deepEqual([b2.status, b2.lastError], ['error', 'hostname_taken']);
  assert.equal((await ingest(hostname, pA.publicKey)).status, 202);
  assert.equal((await ingest(hostname, pB.publicKey)).status, 403);
  // A new claim of a live name says so at once.
  const c = await addDomain(B.client, pB.id, hostname.toUpperCase()).catch(() => null);
  assert.equal(c, null, 'duplicate in B\'s project (409)');
  await B.client.req('DELETE', url(pB.id, `/${squat.id}`));
  const late = await addDomain(B.client, pB.id, hostname);
  assert.deepEqual([late.status, late.lastError], ['error', 'hostname_taken']);
  await B.client.req('DELETE', url(pB.id, `/${late.id}`));
  await A.client.req('DELETE', url(pA.id, `/${d.id}`));
});

test('check now is throttled to one every 10 s per domain (429 with Retry-After)', async () => {
  const d = await addDomain(A.client, pA.id, dom('throttle'));
  const r = await A.client.req('POST', url(pA.id, `/${d.id}/check`));
  assert.equal(r.status, 429);
  assert.ok(Number(r.headers.get('retry-after')) >= 1);
  await q(`UPDATE custom_domains SET last_checked_at = now() - interval '11 seconds' WHERE id = $1`, [d.id]);
  assert.equal((await A.client.req('POST', url(pA.id, `/${d.id}/check`))).status, 200);
  assert.equal((await A.client.req('POST', url(pA.id, `/${randomUUID()}/check`))).status, 404);
  assert.equal((await A.client.req('POST', url(pA.id, '/not-a-uuid/check'))).status, 400);
  await A.client.req('DELETE', url(pA.id, `/${d.id}`));
});

test('deleting the project keeps the host closed (tombstone); an unverified domain simply goes', async () => {
  const p = (await A.client.req('POST', '/api/v1/projects', { name: 'cd-tmp' })).json;
  const hostname = dom('tomb');
  const d = await addDomain(A.client, p.id, hostname);
  const pending = await addDomain(A.client, p.id, dom('tomb-pending'));
  setDns(d);
  await checkNow(A.orgId, d.id);
  const del = await A.client.req('DELETE', `/api/v1/projects/${p.id}`);
  assert.ok(del.status < 300, del.text);
  await svc.refresh();
  assert.equal((await hostReq(hostname, 'GET', '/login')).status, 404);
  assert.equal((await hostReq(hostname, 'GET', '/sdk/sheeptrack.js')).status, 404);
  await svc.runJob();
  const rows = (await q('SELECT id, status, project_id FROM custom_domains WHERE id = ANY($1)', [[d.id, pending.id]])).rows;
  assert.deepEqual(rows, [{ id: d.id, status: 'removed', project_id: null }]);
  await operator.req('POST', `/api/v1/operator/custom-domains/${d.id}/forget`);
});

test('the index function is the only cross-organization path: the app role reads nothing of custom_domains without an organization', async () => {
  const d = await addDomain(A.client, pA.id, dom('rls'));
  await q('BEGIN');
  try {
    await q('SET LOCAL ROLE sheeptrack_app');
    assert.equal((await q('SELECT count(*)::int AS n FROM custom_domains')).rows[0].n, 0, 'no organization set: RLS hides every row');
    await q(`SELECT set_config('app.org_id', $1, true)`, [B.orgId]);
    assert.equal((await q('SELECT count(*)::int AS n FROM custom_domains WHERE id = $1', [d.id])).rows[0].n, 0, 'another organization sees nothing');
    const idx = await q('SELECT * FROM custom_domain_index()');
    assert.ok(idx.rows.some((r) => r.id === d.id), 'the routing index sees every organization');
    assert.ok(!idx.fields.map((f) => f.name).includes('verification_token'), 'tokens never leave through the index');
  } finally { await q('ROLLBACK'); }
  await A.client.req('DELETE', url(pA.id, `/${d.id}`));
});
