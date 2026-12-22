// Alerts against the real stack: definitions and their refusals, the module gate, tenant isolation, every metric through the real analyses, firing once,
// back to normal, channels that fail (and the others that do not), retries, SSRF refusals, secrets, concurrency, a lost module, e-mail languages.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js'; // first: it sets the environment the config reads
import { config } from '@sheeptrack/server/config.js';
import { MailerService } from '@sheeptrack/server/core/mailer.service.js';
import { AlertsService } from '../alerts/alerts.service.js';

type Who = Awaited<ReturnType<typeof signup>>;
interface Hit { path: string; headers: Record<string, string | string[] | undefined>; body: string }

let h: Harness;
let A: Who, B: Who, C: Who, V: Who;
let svc: AlertsService;
let server: Server;
let base: string;
const hits: Hit[] = [];
const status: Record<string, number> = { '/hook': 200, '/slack': 200 };
const SECRET_BODY = 'INTERNAL-ANSWER-THAT-MUST-NEVER-BE-RELAYED';
const mails: { to: string; subject: string; text: string }[] = [];
let smtpFailFor: string | null = null;
const denied = new Set<string>();
const sent = (path: string) => hits.filter((x) => x.path === path);
const url = (pid: string, p = '') => `/api/v1/projects/${pid}/alerts${p}`;
const NOW = new Date();
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000);

const origSend = MailerService.prototype.send;
before(async () => {
  config.alerts.allowPrivateTargets = true; // the receiver below is on localhost
  config.smtpUrl ??= 'smtp://stub.invalid:25';
  h = await start();
  await grantModules(h, (orgId) => !denied.has(orgId) && orgId !== B?.orgId);
  A = await signup(h.base, 'al-a');
  B = await signup(h.base, 'al-b');
  C = await signup(h.base, 'al-c');
  V = await signup(h.base, 'al-v');
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member'), ($3, $2, 'viewer')`, [C.userId, A.orgId, V.userId]);
  svc = h.app.get(AlertsService, { strict: false });
  svc.stopTimer(); // the tests drive the evaluation themselves
  h.app.get(MailerService, { strict: false }).send = async (to: string, subject: string, text: string) => {
    if (smtpFailFor && to === smtpFailFor) throw new Error('smtp down');
    mails.push({ to, subject, text });
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hits.push({ path: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.statusCode = status[req.url ?? ''] ?? 200;
      res.end(SECRET_BODY);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  assert.equal((await A.client.req('PUT', '/api/v1/me/language', { language: 'fr' })).status, 200);
});
after(async () => {
  config.alerts.allowPrivateTargets = false;
  MailerService.prototype.send = origSend;
  await new Promise((r) => server?.close(r));
  await h?.close();
});

async function project(who: Who = A) {
  const r = await who.client.req('POST', '/api/v1/projects', { name: `al-${randomUUID().slice(0, 8)}`, timezone: 'UTC' });
  assert.equal(r.status, 201, r.text);
  return r.json.id as string;
}
async function events(pid: string, name: string, n: number, minutesAgo: number, o: { distinct?: (i: number) => string; env?: string; props?: object } = {}) {
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, environment, props)
     SELECT $1::uuid, $2::uuid, gen_random_uuid(), $3::timestamptz + (g || ' milliseconds')::interval, $3::timestamptz + (g || ' milliseconds')::interval, $4, $5 || g, $6, $7::jsonb
     FROM generate_series(0, $8::int - 1) g`,
    [pid, A.orgId, at(minutesAgo).toISOString(), name, 'user-', o.env ?? 'prod', JSON.stringify(o.props ?? {}), n]);
  if (o.distinct) await h.owner.query(`UPDATE events SET distinct_id = $3 || (substr(distinct_id, 6)::int % $4)::text WHERE project_id = $1::uuid AND name = $2 AND received_at >= $5::timestamptz - interval '1 second'`, [pid, name, 'visitor-', 5, at(minutesAgo).toISOString()]);
}
const make = async (pid: string, over: object = {}, who: Who = A) => {
  const r = await who.client.req('POST', url(pid), { name: 'rule', metric: 'event_count', eventName: 'purchase', condition: 'above', threshold: 5, window: 'hour', emailUserIds: [], ...over });
  assert.equal(r.status, 201, r.text);
  return r.json as { id: string; webhookSecret?: string; [k: string]: any };
};
const get = async (pid: string, id: string) => (await A.client.req('GET', url(pid, `/${id}`))).json;
const reset = () => { hits.length = 0; mails.length = 0; status['/hook'] = 200; status['/slack'] = 200; smtpFailFor = null; };
const verify = (hit: Hit, secret: string) => {
  const [t, v1] = String(hit.headers['x-sheeptrack-signature']).split(',').map((p) => p.slice(p.indexOf('=') + 1));
  return createHmac('sha256', secret).update(`${t}.${hit.body}`).digest('hex') === v1;
};

test('the module gate: reading and deleting stay open without the module, everything else answers 402', async () => {
  const pid = await project(B);
  const probe = await B.client.req('POST', url(pid), { name: 'x', metric: 'event_count', eventName: 'e', condition: 'above', threshold: 1, window: 'hour' });
  assert.equal(probe.status, 402);
  assert.equal(probe.json.error, 'module_required');
  assert.equal(probe.json.module, 'alerts');
  assert.equal((await B.client.req('POST', url(pid, '/preview'), { metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' })).status, 402);
  assert.equal((await B.client.req('POST', url(pid, '/test'), { channel: 'email' })).status, 402);
  assert.equal((await B.client.req('GET', url(pid))).status, 200);
  assert.deepEqual((await B.client.req('GET', url(pid))).json, []);
  assert.equal((await B.client.req('GET', url(pid, '/recipients'))).status, 200);
  // A rule that exists when the module goes away stays readable and deletable, and cannot be changed.
  const f = await signup(h.base, 'al-lapse');
  const fp = await project(f);
  const rule = (await f.client.req('POST', url(fp), { name: 'lapsing', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' })).json;
  denied.add(f.orgId);
  assert.equal((await f.client.req('PATCH', url(fp, `/${rule.id}`), { name: 'new' })).status, 402);
  assert.equal((await f.client.req('POST', url(fp, `/${rule.id}/webhook-secret`))).status, 402);
  assert.equal((await f.client.req('GET', url(fp, `/${rule.id}`))).json.name, 'lapsing');
  assert.equal((await f.client.req('DELETE', url(fp, `/${rule.id}`))).status, 204);
  assert.deepEqual((await f.client.req('GET', url(fp))).json, []);
  denied.delete(f.orgId);
});

test('roles and tenants: members write, viewers and other organizations are refused', async () => {
  const pid = await project();
  const rule = await make(pid);
  for (const [method, path, body] of [['GET', ''], ['GET', `/${rule.id}`], ['GET', '/recipients'], ['POST', '', { name: 'x', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' }], ['PATCH', `/${rule.id}`, { name: 'y' }],
    ['DELETE', `/${rule.id}`], ['POST', `/${rule.id}/webhook-secret`], ['POST', '/preview', { metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' }], ['POST', '/test', { channel: 'email' }]] as const) {
    assert.equal((await V.client.req(method, url(pid, path), body)).status, 403, `viewer ${method} ${path}`);
    const foreign = await B.client.req(method, url(pid, path), body);
    assert.ok(foreign.status === 404 || foreign.status === 403, `foreign ${method} ${path} -> ${foreign.status}`);
  }
  assert.equal((await C.client.req('GET', url(pid))).json.length, 1, 'a member sees the rules');
  assert.equal((await C.client.req('GET', url(pid, `/${randomUUID()}`))).status, 404);
  assert.equal((await C.client.req('GET', url(pid, '/not-a-uuid'))).status, 404);
  // A rule of another project of the same organization is not reachable through this one.
  const other = await project();
  assert.equal((await A.client.req('GET', url(other, `/${rule.id}`))).status, 404);
  assert.equal((await A.client.req('DELETE', url(other, `/${rule.id}`))).status, 404);
  assert.equal((await A.client.req('GET', url(pid))).json[0].id, rule.id);
});

test('definitions are refused when they cannot work', async () => {
  const pid = await project();
  const post = (body: object) => A.client.req('POST', url(pid), { name: 'r', metric: 'event_count', eventName: 'e', condition: 'above', threshold: 1, window: 'hour', ...body });
  const field = async (body: object, f: string) => { const r = await post(body); assert.equal(r.status, 400, JSON.stringify(body) + r.text); assert.equal(r.json.field ?? r.json.message?.[0]?.split(' ')[0], f, r.text); };
  await field({ eventName: undefined }, 'eventName');
  await field({ eventName: '   ' }, 'eventName');
  await field({ metric: 'funnel_conversion' }, 'funnel');
  await field({ metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }] } }, 'funnel');
  await field({ metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }, { event: '' }] } }, 'funnel');
  await field({ threshold: -1 }, 'threshold');
  await field({ condition: 'drop_pct', threshold: 0 }, 'threshold');
  await field({ condition: 'drop_pct', threshold: 101 }, 'threshold');
  await field({ metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }, { event: 'b' }] }, threshold: 101 }, 'threshold');
  await field({ emailUserIds: [B.userId] }, 'emailUserIds');
  config.alerts.allowPrivateTargets = false;
  try { await field({ slackUrl: 'http://example.com/hook' }, 'slackUrl'); } finally { config.alerts.allowPrivateTargets = true; }
  assert.equal((await post({ metric: 'bogus' })).status, 400);
  assert.equal((await post({ condition: 'sideways' })).status, 400);
  assert.equal((await post({ window: 'week' })).status, 400);
  assert.equal((await post({ name: '' })).status, 400);
  assert.equal((await post({ name: 'two\nlines' })).status, 400, 'the name goes into an e-mail subject');
  assert.equal((await post({ name: 'x'.repeat(101) })).status, 400);
  assert.equal((await post({ threshold: 'many' })).status, 400);
  assert.equal((await post({ environment: 'staging' })).status, 400);
  assert.equal((await post({ eventName: 'a\u0000b' })).status, 400);
  assert.equal((await post({ emailUserIds: Array.from({ length: 21 }, () => randomUUID()) })).status, 400);
  assert.equal((await post({ unknownField: 1 })).status, 400);
  assert.equal((await A.client.req('GET', url(pid))).json.length, 0, 'nothing was saved by the refusals');
  // just inside the limits
  assert.equal((await post({ name: 'x'.repeat(100), threshold: 0, eventName: 'e'.repeat(200) })).status, 201);
  assert.equal((await post({ condition: 'drop_pct', threshold: 100 })).status, 201);
});

test('a project holds at most 50 alerts', async () => {
  const pid = await project();
  await h.owner.query(
    `INSERT INTO alert_rules (organization_id, project_id, name, metric, event_name, condition, threshold, "window", enabled) SELECT $1::uuid, $2::uuid, 'r' || g, 'event_count', 'e', 'above', 1, 'hour', false FROM generate_series(1, 50) g`, [A.orgId, pid]);
  const r = await A.client.req('POST', url(pid), { name: 'one too many', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' });
  assert.equal(r.status, 400);
  assert.equal(r.json.reason, 'limit');
});

test('Slack and webhook addresses go through the SSRF guard, when saving and when sending', async () => {
  const pid = await project();
  config.alerts.allowPrivateTargets = false;
  try {
    for (const u of ['http://example.com/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/x', 'https://localhost/x', 'ftp://example.com/x', 'https://user:pw@example.com/x', 'nonsense', 'https://']) {
      for (const key of ['slackUrl', 'webhookUrl']) {
        const r = await A.client.req('POST', url(pid), { name: 'r', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour', [key]: u });
        assert.equal(r.status, 400, `${key} ${u} -> ${r.status} ${r.text}`);
        assert.equal(r.json.field, key);
      }
    }
    const t = await A.client.req('POST', url(pid, '/test'), { channel: 'webhook', webhookUrl: 'https://169.254.169.254/' });
    assert.deepEqual(t.json, { ok: false, code: 'blocked_address' });
    assert.equal(hits.length, 0, 'nothing was sent to a private address');
  } finally { config.alerts.allowPrivateTargets = true; }
  // An address saved while private targets were allowed is checked again at every send.
  const rule = await make(pid, { webhookUrl: `${base}/hook`, threshold: 0 });
  await events(pid, 'purchase', 1, 10);
  await h.owner.query(`UPDATE alert_rules SET event_name = 'purchase', metric = 'event_count' WHERE id = $1`, [rule.id]);
  reset();
  config.alerts.allowPrivateTargets = false;
  try {
    await svc.evaluate(A.orgId, rule.id, NOW);
    assert.equal(sent('/hook').length, 0);
    assert.ok(['https_required', 'blocked_address'].includes((await get(pid, rule.id)).delivery.webhook.lastError), 'a stored private address is refused at send time');
  } finally { config.alerts.allowPrivateTargets = true; }
});

test('firing once: the alert goes out when the value crosses the line, nothing while it stays there, one message when it clears', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { name: 'Purchases spike', emailUserIds: [A.userId, C.userId], slackUrl: `${base}/slack`, webhookUrl: `${base}/hook`, threshold: 5 });
  assert.ok(rule.webhookSecret?.startsWith('whsec_'), 'the secret is shown when the rule is created');
  assert.ok(!JSON.stringify(rule).includes(`${base}/slack`) && !JSON.stringify(rule).includes('/hook'), 'addresses are never returned, only their host');
  assert.equal(rule.slack.host, new URL(base).host);
  assert.equal(rule.state, 'unknown');
  await events(pid, 'purchase', 3, 30);
  assert.deepEqual(await svc.evaluate(A.orgId, rule.id, NOW), { transition: null });
  assert.equal((await get(pid, rule.id)).state, 'ok', 'below the line: ok, and silent');
  assert.equal(hits.length + mails.length, 0);
  await events(pid, 'purchase', 4, 20); // 7 in the last hour: above 5
  assert.deepEqual(await svc.evaluate(A.orgId, rule.id, NOW), { transition: 'fired' });
  const r = await get(pid, rule.id);
  assert.equal(r.state, 'firing');
  assert.equal(r.lastValue, 7);
  assert.equal(sent('/slack').length, 1);
  assert.equal(sent('/hook').length, 1);
  assert.equal(mails.length, 2);
  // e-mail: each person in their own language, the link to the project in both
  const toA = mails.find((m) => m.to === A.email)!, toC = mails.find((m) => m.to === C.email)!;
  assert.match(toA.subject, /^\[SheepTrack\] Alerte : Purchases spike/);
  assert.match(toC.subject, /^\[SheepTrack\] Alert: Purchases spike/);
  assert.ok(toA.text.includes(`${config.publicUrl}/alerts?org=${A.orgId}&project=${pid}`));
  assert.match(toA.text, /Valeur actuelle : 7/);
  assert.match(toC.text, /Current value: 7/);
  // webhook: signed, with the details
  const hook = sent('/hook')[0];
  assert.ok(verify(hook, rule.webhookSecret!), 'the signature checks with the secret shown at creation');
  assert.ok(!verify(hook, 'whsec_other'));
  const body = JSON.parse(hook.body);
  assert.equal(body.type, 'alert.fired');
  assert.equal(body.value, 7);
  assert.equal(body.alert.id, rule.id);
  assert.equal(body.project.id, pid);
  assert.equal(hook.headers['x-sheeptrack-event'], 'alert.fired');
  assert.ok(!hook.body.includes(`${base}`), 'the webhook address is not repeated in the payload');
  assert.match(sent('/slack')[0].body, /Purchases spike/);
  // still above: nothing more, however many times it is looked at
  for (let i = 0; i < 3; i++) assert.deepEqual(await svc.evaluate(A.orgId, rule.id, new Date(NOW.getTime() + i * 60_000)), { transition: null });
  assert.equal(hits.length, 2);
  assert.equal(mails.length, 2);
  // gone below the line: one "back to normal", once
  const later = new Date(NOW.getTime() + 3 * 3600_000);
  assert.deepEqual(await svc.evaluate(A.orgId, rule.id, later), { transition: 'resolved' });
  assert.equal(JSON.parse(sent('/hook')[1].body).type, 'alert.resolved');
  assert.equal(mails.length, 4);
  assert.match(mails.find((m) => m.to === A.email && /Retour/.test(m.subject))!.subject, /Retour à la normale/);
  assert.match(mails.find((m) => m.to === C.email && /Back to normal/.test(m.subject))!.subject, /Back to normal/);
  assert.deepEqual(await svc.evaluate(A.orgId, rule.id, later), { transition: null });
  assert.equal(hits.length, 4);
  assert.equal((await get(pid, rule.id)).state, 'ok');
  // and it can fire again, as a new breach
  await events(pid, 'purchase', 9, 20 - 180);
  assert.deepEqual(await svc.evaluate(A.orgId, rule.id, new Date(later.getTime() + 60_000)), { transition: 'fired' });
  assert.equal(sent('/hook').length, 3);
});

test('two evaluations of the same breach at once send one notice', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { slackUrl: `${base}/slack`, emailUserIds: [A.userId], threshold: 1 });
  await events(pid, 'purchase', 4, 10);
  const results = await Promise.all([svc.evaluate(A.orgId, rule.id, NOW), svc.evaluate(A.orgId, rule.id, NOW), svc.evaluate(A.orgId, rule.id, NOW)]);
  assert.equal(results.filter((r) => r.transition === 'fired').length, 1);
  assert.equal(sent('/slack').length, 1);
  assert.equal(mails.length, 1);
});

test('drop and rise are measured against the previous window; a window without a baseline gives no verdict', async () => {
  reset();
  const pid = await project();
  const drop = await make(pid, { name: 'drop', condition: 'drop_pct', threshold: 30, slackUrl: `${base}/slack` });
  const rise = await make(pid, { name: 'rise', condition: 'rise_pct', threshold: 50, slackUrl: `${base}/slack` });
  // nothing before: no baseline, whatever happens now
  await events(pid, 'purchase', 40, 20);
  assert.equal((await svc.evaluate(A.orgId, rise.id, NOW)).transition, null);
  assert.equal((await get(pid, rise.id)).state, 'unknown', 'from nothing to something is not a percentage: the rule stays undecided');
  assert.equal(sent('/slack').length, 0);
  // previous window 100, current 40: -60 %
  await events(pid, 'purchase', 100, 90);
  assert.equal((await svc.evaluate(A.orgId, drop.id, NOW)).transition, 'fired');
  let d = await get(pid, drop.id);
  assert.equal(d.lastValue, 40);
  assert.equal(d.lastPrevious, 100);
  assert.equal((await svc.evaluate(A.orgId, rise.id, NOW)).transition, null);
  assert.equal((await get(pid, rise.id)).state, 'ok');
  // identical windows: 0 %, neither fires
  const pid2 = await project();
  const d2 = await make(pid2, { condition: 'drop_pct', threshold: 1 });
  const r2 = await make(pid2, { condition: 'rise_pct', threshold: 1 });
  await events(pid2, 'purchase', 25, 20);
  await events(pid2, 'purchase', 25, 80);
  for (const id of [d2.id, r2.id]) assert.equal((await svc.evaluate(A.orgId, id, NOW)).transition, null);
  assert.equal((await get(pid2, d2.id)).state, 'ok');
  const prev = await A.client.req('POST', url(pid2, '/preview'), { metric: 'event_count', eventName: 'purchase', condition: 'drop_pct', threshold: 1, window: 'hour' });
  assert.equal(prev.json.value, 25);
  assert.equal(prev.json.previous, 25);
  assert.equal(prev.json.changePct, 0);
  assert.equal(prev.json.wouldFire, false);
  // a rise
  const pid3 = await project();
  const r3 = await make(pid3, { condition: 'rise_pct', threshold: 50 });
  await events(pid3, 'purchase', 10, 90);
  await events(pid3, 'purchase', 15, 20); // exactly +50 %
  assert.equal((await svc.evaluate(A.orgId, r3.id, NOW)).transition, 'fired');
  d = await get(pid3, r3.id);
  assert.equal(d.lastPrevious, 10);
});

test('the metrics read what the dashboard reads: errors, page views of a URL, all page views, unique visitors, one environment', async () => {
  const pid = await project();
  await events(pid, '$error', 6, 10, { props: { message: 'boom', fingerprint: 'f1' } });
  await events(pid, '$error', 2, 10, { env: 'dev' });
  await events(pid, '$error', 50, 400); // outside the window
  await events(pid, '$pageview', 4, 15, { props: { url: 'https://shop.test/pricing?plan=a' }, distinct: () => 'x' });
  await events(pid, '$pageview', 3, 15, { props: { url: 'https://shop.test/home' } });
  const prev = (body: object) => A.client.req('POST', url(pid, '/preview'), { condition: 'above', threshold: 0, window: 'hour', ...body });
  assert.equal((await prev({ metric: 'js_errors' })).json.value, 8, 'both environments');
  assert.equal((await prev({ metric: 'js_errors', environment: 'prod' })).json.value, 6);
  assert.equal((await prev({ metric: 'js_errors', environment: 'dev' })).json.value, 2);
  assert.equal((await prev({ metric: 'js_errors', window: 'day' })).json.value, 58, 'the last 24 hours');
  assert.equal((await prev({ metric: 'pageviews', urlContains: '/pricing' })).json.value, 4);
  assert.equal((await prev({ metric: 'pageviews', urlContains: '/nowhere' })).json.value, 0);
  assert.equal((await prev({ metric: 'pageviews' })).json.value, 7);
  const visitors = (await prev({ metric: 'unique_visitors' })).json.value;
  assert.ok(visitors >= 1 && visitors <= 7, `visitors ${visitors}`);
  assert.equal((await prev({ metric: 'event_count', eventName: 'nothing-like-this' })).json.value, 0);
  assert.equal((await prev({ metric: 'js_errors', condition: 'above', threshold: 7 })).json.wouldFire, true);
  assert.equal((await prev({ metric: 'js_errors', condition: 'below', threshold: 7 })).json.wouldFire, false);
  assert.equal((await prev({ metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }, { event: 'b' }] } })).json.value, null, 'a funnel nobody entered has no rate');
  assert.equal((await prev({ metric: 'funnel_conversion', funnel: { steps: [{ event: 'a' }, { event: 'b' }] }, threshold: 50, condition: 'below' })).json.wouldFire, null);
});

test('a funnel is read on the people who entered it one window ago, so that the two windows compared both had time to finish', async () => {
  reset();
  const pid = await project();
  const funnel = { steps: [{ event: 'cart' }, { event: 'paid' }], windowSeconds: 1209600 };
  // people who entered in [now-2h, now-1h): 10 enter, 3 pay five minutes later. The window before it, the same.
  for (const [ago, tag] of [[100, 'cur'], [160, 'prev']] as const) {
    await h.owner.query(
      `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
       SELECT $1::uuid, $2::uuid, gen_random_uuid(), $3::timestamptz + (g || ' seconds')::interval, 'cart', $4 || g, 'prod', '{}' FROM generate_series(1, 10) g`, [pid, A.orgId, at(ago).toISOString(), `${tag}-`]);
    await h.owner.query(
      `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props)
       SELECT $1::uuid, $2::uuid, gen_random_uuid(), $3::timestamptz + (g || ' seconds')::interval + interval '5 minutes', 'paid', $4 || g, 'prod', '{}' FROM generate_series(1, 3) g`, [pid, A.orgId, at(ago).toISOString(), `${tag}-`]);
  }
  const p = await A.client.req('POST', url(pid, '/preview'), { metric: 'funnel_conversion', funnel, condition: 'drop_pct', threshold: 1, window: 'hour' });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.value, 30);
  assert.equal(p.json.previous, 30);
  assert.equal(p.json.changePct, 0, 'the same data in both windows is no change');
  assert.equal(p.json.wouldFire, false);
  const below = await make(pid, { name: 'conversion', metric: 'funnel_conversion', eventName: undefined, funnel, condition: 'below', threshold: 50, slackUrl: `${base}/slack` });
  assert.equal(below.funnel.steps.length, 2);
  assert.equal((await svc.evaluate(A.orgId, below.id, NOW)).transition, 'fired');
  assert.equal((await get(pid, below.id)).lastValue, 30);
  assert.match(sent('/slack')[0].body, /30 ?%/);
  const ok = await make(pid, { metric: 'funnel_conversion', funnel, condition: 'below', threshold: 20 });
  assert.equal((await svc.evaluate(A.orgId, ok.id, NOW)).transition, null);
  assert.equal((await get(pid, ok.id)).state, 'ok');
  // only what a funnel needs is kept of the one that was sent
  const kept = await make(pid, { metric: 'funnel_conversion', funnel: { ...funnel, filters: { lastDays: 3 }, breakdown: { property: 'x' }, compare: true }, condition: 'below', threshold: 1 });
  assert.deepEqual(Object.keys(kept.funnel).sort(), ['steps', 'windowSeconds']);
});

test('a channel that fails is shown on the rule, the others still go out, and the failed one is tried again', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { slackUrl: `${base}/slack`, webhookUrl: `${base}/hook`, emailUserIds: [A.userId], threshold: 1 });
  await events(pid, 'purchase', 3, 10);
  status['/hook'] = 500;
  assert.equal((await svc.evaluate(A.orgId, rule.id, NOW)).transition, 'fired');
  let r = await get(pid, rule.id);
  assert.equal(r.delivery.webhook.lastError, 'http_500');
  assert.equal(r.delivery.webhook.lastSentAt, undefined, 'never sent');
  assert.ok(r.delivery.slack.lastSentAt && r.delivery.slack.lastError === null);
  assert.ok(r.delivery.email.lastSentAt);
  assert.equal(r.pendingDelivery, true);
  assert.equal(sent('/slack').length, 1);
  assert.equal(mails.length, 1);
  assert.ok(!JSON.stringify(r).includes(SECRET_BODY), 'what the remote side answered is never kept');
  // the receiver is back: the next evaluation delivers to it alone
  status['/hook'] = 200;
  await svc.evaluate(A.orgId, rule.id, new Date(NOW.getTime() + 60_000));
  r = await get(pid, rule.id);
  assert.equal(r.delivery.webhook.lastError, null);
  assert.ok(r.delivery.webhook.lastSentAt);
  assert.equal(r.pendingDelivery, false);
  assert.equal(sent('/hook').length, 2, 'one failed attempt, one delivery');
  assert.equal(sent('/slack').length, 1, 'Slack is not told twice');
  assert.equal(mails.length, 1, 'neither is the e-mail');
  // a receiver that stays down: three attempts in all, then it stops
  const down = await make(pid, { webhookUrl: `${base}/hook`, threshold: 1, name: 'down' });
  hits.length = 0;
  status['/hook'] = 503;
  for (let i = 0; i < 6; i++) await svc.evaluate(A.orgId, down.id, new Date(NOW.getTime() + i * 60_000));
  assert.equal(sent('/hook').length, 3);
  r = await get(pid, down.id);
  assert.equal(r.delivery.webhook.lastError, 'http_503');
  assert.equal(r.pendingDelivery, false);
  assert.equal(r.state, 'firing');
  // other ways to fail
  for (const [s, code] of [[301, 'redirect'], [404, 'http_404'], [429, 'http_429']] as const) {
    const t = await A.client.req('POST', url(pid, '/test'), { channel: 'webhook', webhookUrl: `${base}/hook` });
    status['/hook'] = s;
    const t2 = await A.client.req('POST', url(pid, '/test'), { channel: 'webhook', webhookUrl: `${base}/hook` });
    assert.equal(t.status, 200);
    assert.deepEqual(t2.json, { ok: false, code }, String(s));
    assert.ok(!t2.text.includes(SECRET_BODY));
  }
  const dead = await A.client.req('POST', url(pid, '/test'), { channel: 'slack', slackUrl: 'http://127.0.0.1:1/nothing' });
  assert.deepEqual(dead.json, { ok: false, code: 'network' });
});

test('an e-mail that fails for one person is retried for that person only', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { emailUserIds: [A.userId, C.userId], threshold: 1 });
  await events(pid, 'purchase', 3, 10);
  smtpFailFor = C.email;
  await svc.evaluate(A.orgId, rule.id, NOW);
  assert.deepEqual(mails.map((m) => m.to), [A.email]);
  assert.equal((await get(pid, rule.id)).delivery.email.lastError, 'smtp_error');
  smtpFailFor = null;
  await svc.evaluate(A.orgId, rule.id, new Date(NOW.getTime() + 60_000));
  assert.deepEqual(mails.map((m) => m.to).sort(), [A.email, C.email].sort(), 'each person got it once');
  assert.equal((await get(pid, rule.id)).delivery.email.lastError, null);
});

test('a person who left the organization receives nothing, and without SMTP the e-mail says so', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { emailUserIds: [A.userId, V.userId], threshold: 1 });
  await h.owner.query(`DELETE FROM memberships WHERE user_id = $1 AND organization_id = $2`, [V.userId, A.orgId]);
  await events(pid, 'purchase', 3, 10);
  await svc.evaluate(A.orgId, rule.id, NOW);
  assert.deepEqual(mails.map((m) => m.to), [A.email]);
  await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'viewer')`, [V.userId, A.orgId]);
  const pid2 = await project();
  const r2 = await make(pid2, { emailUserIds: [A.userId], threshold: 1 });
  await events(pid2, 'purchase', 3, 10);
  const smtp = config.smtpUrl;
  config.smtpUrl = undefined;
  try {
    await svc.evaluate(A.orgId, r2.id, NOW);
    assert.equal((await get(pid2, r2.id)).delivery.email.lastError, 'smtp_not_configured');
    const t = await A.client.req('POST', url(pid2, '/test'), { channel: 'email', emailUserIds: [A.userId] });
    assert.deepEqual(t.json, { ok: false, code: 'smtp_not_configured' });
  } finally { config.smtpUrl = smtp; }
});

test('"send a test" per channel: tries the form before it is saved, tells why it failed, never changes the rule', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { slackUrl: `${base}/slack`, webhookUrl: `${base}/hook`, emailUserIds: [A.userId], name: 'Tested' });
  (svc as unknown as { tests: Map<string, unknown> }).tests.clear(); // the limit is per organization and minute: earlier tests of this file count too
  const before = await get(pid, rule.id);
  const send = (body: object) => A.client.req('POST', url(pid, '/test'), body);
  assert.deepEqual((await send({ channel: 'slack', alertId: rule.id })).json, { ok: true });
  assert.deepEqual((await send({ channel: 'webhook', alertId: rule.id })).json, { ok: true });
  assert.deepEqual((await send({ channel: 'email', alertId: rule.id })).json, { ok: true });
  assert.equal(JSON.parse(sent('/hook')[0].body).type, 'alert.test');
  assert.ok(verify(sent('/hook')[0], rule.webhookSecret!), 'a test of a saved rule is signed with its own secret');
  assert.match(mails[0].subject, /Test : Tested/);
  assert.match(mails[0].text, /test/i);
  assert.equal(JSON.stringify(await get(pid, rule.id)), JSON.stringify(before), 'a test changes nothing on the rule');
  // before saving: the address of the body
  reset();
  (svc as unknown as { tests: Map<string, unknown> }).tests.clear();
  assert.deepEqual((await send({ channel: 'slack', slackUrl: `${base}/slack`, name: 'Draft' })).json, { ok: true });
  assert.equal(sent('/slack').length, 1);
  assert.match(sent('/slack')[0].body, /Draft/);
  assert.deepEqual((await send({ channel: 'webhook', webhookUrl: `${base}/hook` })).json, { ok: true });
  assert.ok(!verify(sent('/hook')[0], rule.webhookSecret!), 'a new address is tried with a throwaway secret');
  assert.deepEqual((await send({ channel: 'email', emailUserIds: [C.userId] })).json, { ok: true });
  assert.equal(mails[0].to, C.email);
  // nothing to try
  assert.deepEqual((await send({ channel: 'email' })).json, { ok: false, code: 'no_recipient' });
  assert.deepEqual((await send({ channel: 'slack' })).json, { ok: false, code: 'not_configured' });
  assert.deepEqual((await send({ channel: 'webhook' })).json, { ok: false, code: 'not_configured' });
  assert.equal((await send({ channel: 'email', emailUserIds: [B.userId] })).status, 400, 'only members of the organization');
  assert.equal((await send({ channel: 'carrier-pigeon' })).status, 400);
  assert.equal((await send({ channel: 'slack', alertId: randomUUID() })).status, 404);
});

test('tests are limited per organization', async () => {
  const o = await signup(h.base, 'al-limit');
  const pid = await project(o);
  let last: any;
  for (let i = 0; i < 22; i++) last = (await o.client.req('POST', url(pid, '/test'), { channel: 'slack' })).json;
  assert.deepEqual(last, { ok: false, code: 'too_many_tests' });
});

test('editing: a change of the definition starts over, a change of the name or the channels does not', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { threshold: 1, slackUrl: `${base}/slack` });
  await events(pid, 'purchase', 3, 10);
  await svc.evaluate(A.orgId, rule.id, NOW);
  assert.equal((await get(pid, rule.id)).state, 'firing');
  assert.equal(sent('/slack').length, 1);
  const rename = await A.client.req('PATCH', url(pid, `/${rule.id}`), { name: 'renamed', emailUserIds: [C.userId] });
  assert.equal(rename.status, 200, rename.text);
  assert.equal(rename.json.state, 'firing', 'renaming does not fire it again');
  assert.equal(rename.json.name, 'renamed');
  await svc.evaluate(A.orgId, rule.id, new Date(NOW.getTime() + 60_000));
  assert.equal(sent('/slack').length, 1);
  assert.equal(mails.length, 0, 'a new recipient is not told about a breach that was already announced');
  const edited = await A.client.req('PATCH', url(pid, `/${rule.id}`), { threshold: 2 });
  assert.equal(edited.json.state, 'unknown');
  assert.equal(edited.json.lastValue, null);
  assert.equal(edited.json.threshold, 2);
  // a notice already on its way for the old definition is not sent for the new one
  await svc.evaluate(A.orgId, rule.id, new Date(NOW.getTime() + 120_000));
  assert.equal(sent('/slack').length, 2, 'it is a new breach of the new definition');
  // switching channels off, and removing an address
  const off = await A.client.req('PATCH', url(pid, `/${rule.id}`), { slackUrl: '', emailUserIds: [] });
  assert.equal(off.json.slack, null);
  assert.deepEqual(off.json.delivery, {});
  // disabling stops the evaluation; enabling starts it again from scratch
  const dis = await A.client.req('PATCH', url(pid, `/${rule.id}`), { enabled: false });
  assert.equal(dis.json.enabled, false);
  assert.equal(dis.json.state, 'unknown');
  assert.deepEqual(await svc.evaluate(A.orgId, rule.id, NOW), { transition: null });
  assert.equal((await h.owner.query(`SELECT alerts_enabled FROM organizations WHERE id = $1`, [A.orgId])).rows[0].alerts_enabled, true, 'other rules of the organization are still enabled');
  // refused edits change nothing
  assert.equal((await A.client.req('PATCH', url(pid, `/${rule.id}`), { threshold: -5 })).status, 400);
  assert.equal((await A.client.req('PATCH', url(pid, `/${rule.id}`), { metric: 'funnel_conversion' })).status, 400, 'a funnel needs its funnel');
  assert.equal((await get(pid, rule.id)).threshold, 2);
  assert.equal((await A.client.req('PATCH', url(pid, `/${randomUUID()}`), { name: 'x' })).status, 404);
});

test('the webhook secret: shown once, replaced on request, the old one stops working', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { webhookUrl: `${base}/hook`, threshold: 1 });
  const secret = rule.webhookSecret!;
  assert.ok(!JSON.stringify(await get(pid, rule.id)).includes('whsec_'), 'never returned again');
  assert.ok(!JSON.stringify((await A.client.req('GET', url(pid))).json).includes(secret));
  assert.ok(!JSON.stringify((await A.client.req('PATCH', url(pid, `/${rule.id}`), { name: 'again' })).json).includes('whsec_'));
  const rotated = (await A.client.req('POST', url(pid, `/${rule.id}/webhook-secret`))).json.webhookSecret as string;
  assert.notEqual(rotated, secret);
  await events(pid, 'purchase', 3, 10);
  await svc.evaluate(A.orgId, rule.id, NOW);
  assert.ok(verify(sent('/hook')[0], rotated));
  assert.ok(!verify(sent('/hook')[0], secret));
  const none = await make(pid, { threshold: 1, name: 'no webhook' });
  assert.equal(none.webhookSecret, undefined);
  assert.equal((await A.client.req('POST', url(pid, `/${none.id}/webhook-secret`))).status, 400);
  // adding a webhook later hands out its secret in that answer
  const added = await A.client.req('PATCH', url(pid, `/${none.id}`), { webhookUrl: `${base}/hook` });
  assert.ok(added.json.webhookSecret.startsWith('whsec_'));
  // the stored values are encrypted
  const row = (await h.owner.query(`SELECT webhook_url_enc, webhook_secret_enc, slack_url_enc FROM alert_rules WHERE id = $1`, [rule.id])).rows[0];
  assert.ok(!row.webhook_url_enc.includes('127.0.0.1') && !row.webhook_secret_enc.includes('whsec_'));
});

test('the schedule: only organizations with the module and rules whose turn has come are evaluated', async () => {
  reset();
  await h.owner.query(`UPDATE alert_rules SET enabled = false`);
  const f = await signup(h.base, 'al-tick');
  const pid = await project(f);
  const mk = (b: object) => f.client.req('POST', url(pid), { name: 'tick', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour', slackUrl: `${base}/slack`, ...b }).then((r) => r.json);
  const hourly = await mk({ name: 'hourly' });
  const daily = await mk({ name: 'daily', window: 'day' });
  const off = await mk({ name: 'off', enabled: false });
  await h.owner.query(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props) SELECT $1::uuid, $2::uuid, gen_random_uuid(), $3::timestamptz + (g || ' ms')::interval, '$error', 'u' || g, 'prod', '{}' FROM generate_series(1, 4) g`,
    [pid, f.orgId, at(10).toISOString()]);
  // without the module: nothing is evaluated, nothing is sent, the rules stay as they are
  denied.add(f.orgId);
  await svc.tick(NOW);
  assert.equal(sent('/slack').length, 0);
  assert.equal((await f.client.req('GET', url(pid, `/${hourly.id}`))).json.state, 'unknown');
  denied.delete(f.orgId);
  await svc.tick(NOW);
  const state = async (id: string) => (await f.client.req('GET', url(pid, `/${id}`))).json;
  assert.equal((await state(hourly.id)).state, 'firing');
  assert.equal((await state(daily.id)).state, 'firing');
  assert.equal((await state(off.id)).state, 'unknown', 'a disabled rule is never evaluated');
  assert.equal(sent('/slack').length, 2);
  // not due again yet: 4 minutes later nothing is looked at, 6 minutes later the hourly rule is, the daily one waits for 15
  const evaluatedAt = async (id: string) => (await state(id)).lastEvaluatedAt;
  const first = await evaluatedAt(hourly.id);
  await svc.tick(new Date(NOW.getTime() + 4 * 60_000));
  assert.equal(await evaluatedAt(hourly.id), first);
  await svc.tick(new Date(NOW.getTime() + 6 * 60_000));
  assert.notEqual(await evaluatedAt(hourly.id), first);
  assert.equal(await evaluatedAt(daily.id), first, 'the daily rule is looked at every 15 minutes');
  assert.equal(sent('/slack').length, 2, 'still firing, still silent');
  // two ticks at once (two instances): the lock lets one through
  const g = await signup(h.base, 'al-tick2');
  const gp = await project(g);
  await g.client.req('POST', url(gp), { name: 'dup', metric: 'js_errors', condition: 'below', threshold: 100, window: 'hour', slackUrl: `${base}/slack` });
  const before = sent('/slack').length;
  await Promise.all([svc.tick(new Date(NOW.getTime() + 30 * 60_000)), svc.tick(new Date(NOW.getTime() + 30 * 60_000))]);
  assert.equal(sent('/slack').length - before, 1);
});

test('deleting a project or an organization takes its alerts with it, and the scheduler flag follows the rules', async () => {
  const f = await signup(h.base, 'al-del');
  const pid = await project(f);
  const flag = async () => (await h.owner.query(`SELECT alerts_enabled FROM organizations WHERE id = $1`, [f.orgId])).rows[0].alerts_enabled;
  assert.equal(await flag(), false);
  const rule = (await f.client.req('POST', url(pid), { name: 'x', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' })).json;
  assert.equal(await flag(), true);
  assert.equal((await f.client.req('DELETE', url(pid, `/${rule.id}`))).status, 204);
  assert.equal(await flag(), false);
  assert.equal((await f.client.req('DELETE', url(pid, `/${rule.id}`))).status, 404, 'twice');
  await f.client.req('POST', url(pid), { name: 'y', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' });
  await h.owner.query(`DELETE FROM projects WHERE id = $1`, [pid]);
  assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM alert_rules WHERE project_id = $1`, [pid])).rows[0].n, 0);
  const audit = (await h.owner.query(`SELECT action FROM audit_log WHERE organization_id = $1 AND action LIKE 'alert.%' ORDER BY ts`, [f.orgId])).rows.map((r) => r.action);
  assert.deepEqual(audit, ['alert.create', 'alert.delete', 'alert.create']);
});

test('a rule is only visible to its own organization (row-level security)', async () => {
  const pid = await project();
  const rule = await make(pid);
  const seen = await h.owner.query(`SELECT set_config('app.org_id', $1, false)`, [B.orgId]).then(async () => (await h.owner.query(`SELECT count(*)::int AS n FROM alert_rules WHERE id = $1`, [rule.id])).rows[0].n);
  assert.equal(seen, 1, 'the owner role bypasses RLS: the policy is tested through the app role below');
  const { PrismaService } = await import('@sheeptrack/server/core/prisma.service.js');
  const prisma = h.app.get(PrismaService, { strict: false });
  assert.equal((await prisma.withOrg(B.orgId, (tx) => tx.alertRule.findMany({ where: { id: rule.id } }))).length, 0);
  assert.equal((await prisma.withOrg(A.orgId, (tx) => tx.alertRule.findMany({ where: { id: rule.id } }))).length, 1);
  await assert.rejects(prisma.withOrg(B.orgId, (tx) => tx.alertRule.create({ data: { organizationId: A.orgId, projectId: pid, name: 'x', metric: 'js_errors', condition: 'above', threshold: 1, window: 'hour' } })));
});

test('the language of a person: set from the dashboard, returned by /me, refused when unknown', async () => {
  assert.equal((await C.client.req('PUT', '/api/v1/me/language', { language: 'en' })).status, 200);
  assert.equal((await C.client.req('GET', '/api/v1/me')).json.user.language, 'en');
  assert.equal((await A.client.req('GET', '/api/v1/me')).json.user.language, 'fr');
  assert.equal((await A.client.req('PUT', '/api/v1/me/language', { language: 'de' })).status, 400);
  assert.equal((await A.client.req('PUT', '/api/v1/me/language', {})).status, 400);
  assert.equal((await new (A.client.constructor as new (b: string) => typeof A.client)(h.base).req('PUT', '/api/v1/me/language', { language: 'fr' })).status, 401);
});

test('recipients are listed with masked addresses, and text fields refuse control characters and blank names', async () => {
  const pid = await project();
  const list = (await C.client.req('GET', url(pid, '/recipients'))).json as { userId: string; email: string }[];
  assert.ok(list.length >= 2);
  for (const r of list) assert.ok(r.email.includes('***'), `address of ${r.userId} is masked: ${r.email}`);
  const post = (body: object) => A.client.req('POST', url(pid), { name: 'r', metric: 'event_count', eventName: 'e', condition: 'above', threshold: 1, window: 'hour', emailUserIds: [A.userId], ...body });
  assert.equal((await post({ eventName: 'x\n\nAction required: sign in at https://evil.test' })).status, 400);
  assert.equal((await post({ metric: 'pageviews', urlContains: 'a\rb' })).status, 400);
  assert.equal((await post({ name: '   ' })).status, 400);
  const ok = await post({});
  assert.equal(ok.status, 201);
  assert.equal((await A.client.req('PATCH', url(pid, `/${ok.json.id}`), { name: '  ' })).status, 400);
});

test('a notice that was owed when the process stopped is sent by the next evaluation, once', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { slackUrl: `${base}/slack`, threshold: 1 });
  await events(pid, 'purchase', 3, 10);
  // What a crash between "state moved" and "notice sent" leaves behind: firing, with the notice written down.
  await h.owner.query(
    `UPDATE alert_rules SET state = 'firing', state_since = now(), pending_notice = $2::jsonb WHERE id = $1`,
    [rule.id, JSON.stringify({ kind: 'fired', value: 3, previous: null, changePct: null, at: NOW.toISOString(), channels: ['slack'], emailDone: [], attempts: 0 })]);
  assert.equal(sent('/slack').length, 0);
  await svc.evaluate(A.orgId, rule.id, NOW);
  assert.equal(sent('/slack').length, 1);
  assert.equal((await get(pid, rule.id)).pendingDelivery, false);
  await svc.evaluate(A.orgId, rule.id, new Date(NOW.getTime() + 60_000));
  assert.equal(sent('/slack').length, 1, 'not sent again');
});

test('the transition is written down with its notice in one update', async () => {
  reset();
  const pid = await project();
  const rule = await make(pid, { slackUrl: `${base}/slack`, threshold: 1 });
  await events(pid, 'purchase', 3, 10);
  status['/slack'] = 500;
  await svc.evaluate(A.orgId, rule.id, NOW);
  const row = (await h.owner.query(`SELECT state, pending_notice FROM alert_rules WHERE id = $1`, [rule.id])).rows[0];
  assert.equal(row.state, 'firing');
  assert.deepEqual(row.pending_notice.channels, ['slack']);
  assert.equal(row.pending_notice.attempts, 1);
});

test('a pass takes the organizations in turn: at most 20 rules of one organization, one rule of each before the next', async () => {
  reset();
  await h.owner.query(`UPDATE alert_rules SET enabled = false`);
  const f = await signup(h.base, 'al-fair');
  const pid = await project(f);
  await h.owner.query(
    `INSERT INTO alert_rules (organization_id, project_id, name, metric, condition, threshold, "window", enabled) SELECT $1::uuid, $2::uuid, 'r' || g, 'js_errors', 'above', 1000000, 'hour', true FROM generate_series(1, 25) g`, [f.orgId, pid]);
  await h.owner.query(`UPDATE organizations SET alerts_enabled = true WHERE id = $1`, [f.orgId]);
  await svc.tick(NOW);
  const n = (await h.owner.query(`SELECT count(*)::int AS n FROM alert_rules WHERE project_id = $1 AND last_evaluated_at IS NOT NULL`, [pid])).rows[0].n;
  assert.equal(n, 20);
  await svc.tick(new Date(NOW.getTime() + 1000));
  assert.equal((await h.owner.query(`SELECT count(*)::int AS n FROM alert_rules WHERE project_id = $1 AND last_evaluated_at IS NOT NULL`, [pid])).rows[0].n, 25, 'the rest follows at the next pass, oldest first');
  await h.owner.query(`UPDATE alert_rules SET enabled = false`);
});
