// Scheduled reports against the real stack: the routes (402 without the module, roles, tenancy, validation, limits), the run of due schedules
// (content, languages, exactly once with two instances and after a crash, retries, a lost module, a late slot, a failing widget),
// unsubscribing without a session, the test mail, and what each recipient's own custom role lets them see.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js'; // first: it sets the environment the config reads
import { AnalyticsService } from '@sheeptrack/server/analytics/analytics.service.js';
import { Restrictions } from '@sheeptrack/server/auth/restrictions.service.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { randomToken, sha256 } from '@sheeptrack/server/core/crypto.js';
import { MailerService } from '@sheeptrack/server/core/mailer.service.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { CUSTOM_ROLES, type CustomRoleResolver } from '@sheeptrack/server/modules/custom-roles.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { LATE_MS, MAX_ATTEMPTS, MAX_RECIPIENTS, MAX_SCHEDULES_PER_DASHBOARD, RETRY_GAP_MS, ScheduledReportsService } from '../scheduled-reports/scheduled-reports.service.js';
import { signUnsubscribe } from '../scheduled-reports/token.js';

interface Mail { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }
const mails: Mail[] = [];
const failures = new Map<string, number>(); // recipient -> how many sends still fail
const denied = new Set<string>();

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let svc: ScheduledReportsService;
let projectId: string;
let memberA: { client: Client; email: string; userId: string };
let viewerA: { client: Client; email: string; userId: string };
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const base = (pid: string, did: string) => `/api/v1/projects/${pid}/dashboards/${did}/report-schedules`;
const TRENDS = { title: 'Signups', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'signup', math: 'total' }], filters: { lastDays: 30 } } };
const SCHEDULE = { frequency: 'weekly', weekday: 1, hour: 8, timeZone: 'Europe/Paris' };
const mailsTo = (email: string, since = 0) => mails.slice(since).filter((m) => m.to === email);

async function dashboard(client = A.client, pid = projectId, widgets: object[] = [TRENDS], name = `Report ${randomUUID().slice(0, 6)}`): Promise<string> {
  const r = await client.req('POST', `/api/v1/projects/${pid}/dashboards`, { name, widgets });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}
async function invite(role: 'viewer' | 'member') {
  const inv = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `rep-${role}-${randomUUID()}@e2e.test`, role });
  assert.equal(inv.status, 201, inv.text);
  const token = randomToken();
  await q('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256(token), inv.json.id]);
  const client = new Client(h.base);
  assert.equal((await client.req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' })).status, 200);
  const me = await client.req('GET', '/api/v1/me');
  return { client, email: me.json.user.email as string, userId: me.json.user.id as string };
}
const create = (did: string, over: object = {}, who = A.client, pid = projectId) => who.req('POST', base(pid, did), { ...SCHEDULE, recipients: [A.userId, memberA.userId], ...over });
// Whole milliseconds: the service matches the slot it read (a JS Date) against the column, which Postgres keeps to the microsecond.
const setNext = (id: string, ago: string) => q(`UPDATE report_schedules SET next_run_at = date_trunc('milliseconds', now() - $2::interval) WHERE id = $1`, [id, ago]);
const makeDue = (id: string) => setNext(id, '1 hour');
const row = async (id: string) => (await q('SELECT * FROM report_schedules WHERE id = $1', [id])).rows[0];
const deliveries = async (id: string) => (await q('SELECT user_id, state, attempts FROM report_deliveries WHERE schedule_id = $1 ORDER BY user_id', [id])).rows;

before(async () => {
  h = await start();
  await grantModules(h, (orgId) => !denied.has(orgId) && orgId !== B?.orgId);
  A = await signup(h.base, 'rep-a');
  B = await signup(h.base, 'rep-b');
  // tick() looks at every organization: schedules left due by an earlier run of this suite on a reused database would be counted and sent here.
  await q('UPDATE report_schedules SET enabled = false WHERE organization_id NOT IN ($1, $2)', [A.orgId, B.orgId]);
  projectId = (await A.client.req('POST', '/api/v1/projects', { name: 'rep', timezone: 'UTC' })).json.id;
  memberA = await invite('member');
  viewerA = await invite('viewer');
  const mailer = h.app.get(MailerService, { strict: false });
  mailer.send = async (to: string, subject: string, text: string, extras?: { html?: string; headers?: Record<string, string> }) => {
    const left = failures.get(to) ?? 0;
    if (left > 0) { failures.set(to, left - 1); throw new Error('smtp down'); }
    mails.push({ to, subject, text, html: extras?.html, headers: extras?.headers });
  };
  svc = h.app.get(ScheduledReportsService, { strict: false });
});
after(() => h?.close());

test('the module is listed as implemented and the edition provides it', async () => {
  const m = await A.client.req('GET', `/api/v1/organizations/${A.orgId}/modules`);
  assert.equal(m.json.info.scheduled_reports.implemented, true);
  assert.equal(m.json.modules.scheduled_reports, true);
});

test('without the module: reading, pausing and deleting work; creating, changing and testing answer 402 module_required', async () => {
  const did = await dashboard();
  const made = await create(did);
  assert.equal(made.status, 201, made.text);
  denied.add(A.orgId);
  try {
    const b = base(projectId, did);
    for (const [method, path, body] of [['POST', b, { ...SCHEDULE, recipients: [A.userId] }], ['POST', `${b}/test`, {}], ['PATCH', `${b}/${made.json.id}`, { hour: 9 }], ['PATCH', `${b}/${made.json.id}`, { enabled: true }], ['PATCH', `${b}/${made.json.id}`, {}]] as const) {
      const r = await A.client.req(method, path, body);
      assert.equal(r.status, 402, `${method} ${path} ${r.text}`);
      assert.equal(r.json.error, 'module_required');
      assert.equal(r.json.module, 'scheduled_reports');
    }
    const list = await A.client.req('GET', b);
    assert.equal(list.status, 200);
    assert.equal(list.json.length, 1, 'schedules stay visible');
    assert.equal((await A.client.req('PATCH', `${b}/${made.json.id}`, { enabled: false })).json.enabled, false, 'pausing stays open');
    assert.equal((await A.client.req('DELETE', `${b}/${made.json.id}`)).status, 204, 'deleting stays open');
  } finally { denied.delete(A.orgId); }
});

test('roles and tenancy: a viewer cannot read or write, another organization gets 404 everywhere, unknown ids are 404', async () => {
  const did = await dashboard();
  const made = (await create(did)).json;
  const b = base(projectId, did);
  for (const [method, path, body] of [['GET', b], ['GET', `${b}/candidates`], ['POST', b, { ...SCHEDULE, recipients: [A.userId] }], ['POST', `${b}/test`, {}], ['PATCH', `${b}/${made.id}`, { hour: 3 }], ['DELETE', `${b}/${made.id}`]] as const) {
    assert.equal((await viewerA.client.req(method, path, body)).status, 403, `viewer ${method} ${path}`);
    assert.equal((await B.client.req(method, path, body)).status, 404, `foreign ${method} ${path}`);
  }
  assert.equal((await A.client.req('GET', base(projectId, randomUUID()))).status, 404, 'unknown dashboard');
  assert.equal((await A.client.req('PATCH', `${b}/${randomUUID()}`, { hour: 3 })).status, 404, 'unknown schedule');
  assert.equal((await A.client.req('DELETE', `${b}/${randomUUID()}`)).status, 404);
  assert.equal((await A.client.req('DELETE', `${b}/not-a-uuid`)).status, 404, 'not an id');
  // A schedule of dashboard X is not reachable through dashboard Y of the same project.
  const other = await dashboard();
  assert.equal((await A.client.req('PATCH', `${base(projectId, other)}/${made.id}`, { hour: 4 })).status, 404);
  assert.equal((await A.client.req('DELETE', `${base(projectId, other)}/${made.id}`)).status, 404);
  assert.equal((await memberA.client.req('GET', b)).status, 200, 'a member manages schedules');
  assert.equal((await A.client.req('GET', `${b}/candidates`)).json.some((c: { userId: string }) => c.userId === B.userId), false, 'only members of this organization are offered');
});

test('validation: recipients are members only, bounds just inside and outside, weekly needs a day, the time zone must exist', async () => {
  const did = await dashboard();
  const bad = async (over: object, field?: string) => {
    const r = await create(did, over);
    assert.equal(r.status, 400, `${JSON.stringify(over)} -> ${r.text}`);
    if (field) assert.ok(JSON.stringify(r.json).includes(field), `${field} in ${r.text}`);
  };
  await bad({ recipients: [] }, 'recipients');
  await bad({ recipients: ['someone@example.com'] }, 'recipients'); // free e-mail addresses are never accepted
  await bad({ recipients: [B.userId] }, 'invalid_recipient'); // a person of another organization
  await bad({ recipients: [randomUUID()] }, 'invalid_recipient');
  await bad({ recipients: [A.userId, A.userId] }, 'recipients'); // duplicates
  await bad({ recipients: Array.from({ length: MAX_RECIPIENTS + 1 }, () => randomUUID()) }, 'recipients');
  await bad({ hour: 24 }, 'hour');
  await bad({ hour: -1 }, 'hour');
  await bad({ hour: 1.5 }, 'hour');
  await bad({ weekday: 0 }, 'weekday');
  await bad({ weekday: 8 }, 'weekday');
  await bad({ weekday: undefined }, 'weekday'); // weekly without a day
  await bad({ frequency: 'daily' }, 'frequency');
  await bad({ timeZone: 'Mars/Olympus' }, 'timeZone');
  await bad({ timeZone: '+01:00' }, 'timeZone');
  await bad({ timeZone: '' }, 'timeZone');
  await bad({ extra: 1 });
  for (const hour of [0, 23]) assert.equal((await create(did, { hour })).status, 201, `hour ${hour}`);
  const monthly = await create(did, { frequency: 'monthly', weekday: undefined, hour: 6 });
  assert.equal(monthly.status, 201, monthly.text);
  assert.equal(monthly.json.weekday, null);
  const ignored = await create(did, { frequency: 'monthly', weekday: 3 });
  assert.equal(ignored.json.weekday, null, 'a weekday sent with a monthly schedule is ignored');
  assert.equal((await create(did, { recipients: [A.userId, memberA.userId, viewerA.userId] })).status, 201, 'a viewer can receive a report');
});

test('limits: schedules per dashboard, and many requests at once cannot get past them', async () => {
  const did = await dashboard();
  const results = await Promise.all(Array.from({ length: MAX_SCHEDULES_PER_DASHBOARD + 4 }, () => create(did, { recipients: [A.userId] })));
  assert.equal(results.filter((r) => r.status === 201).length, MAX_SCHEDULES_PER_DASHBOARD);
  const refused = results.filter((r) => r.status === 400);
  assert.equal(refused.length, 4);
  assert.equal(refused[0].json.reason, 'limit_reached');
  assert.equal((await A.client.req('GET', base(projectId, did))).json.length, MAX_SCHEDULES_PER_DASHBOARD);
});

test('create and edit: the next slot is computed in the chosen zone, new timing re-arms it, pausing and resuming never replays a missed slot, changes are audited', async () => {
  const did = await dashboard();
  const made = (await create(did, { frequency: 'weekly', weekday: 3, hour: 14, timeZone: 'Asia/Tokyo' })).json;
  const next = new Date(made.nextRunAt);
  assert.ok(next.getTime() > Date.now() && next.getTime() - Date.now() <= 7 * 86_400_000 + 1000);
  assert.equal(next.getUTCHours(), 5, '14:00 in Tokyo is 05:00 UTC');
  assert.equal(next.getUTCDay(), 3, 'a Wednesday (the same in Tokyo at 14:00)');
  assert.deepEqual(made.recipients.map((r: { email: string }) => r.email).sort(), [A.email, memberA.email].sort());
  const b = `${base(projectId, did)}/${made.id}`;
  const moved = await A.client.req('PATCH', b, { hour: 9, timeZone: 'America/New_York' });
  assert.equal(moved.status, 200, moved.text);
  assert.notEqual(moved.json.nextRunAt, made.nextRunAt);
  // 09:00 in New York is 13:00 or 14:00 UTC depending on the season.
  assert.ok([13, 14].includes(new Date(moved.json.nextRunAt).getUTCHours()));
  assert.equal((await A.client.req('PATCH', b, { frequency: 'monthly' })).json.weekday, null, 'switching to monthly drops the weekday');
  assert.equal((await A.client.req('PATCH', b, { frequency: 'weekly' })).status, 400, 'back to weekly needs a day');
  assert.equal((await A.client.req('PATCH', b, { frequency: 'weekly', weekday: 5 })).json.weekday, 5);
  // Paused while a slot passes: resuming counts from now.
  assert.equal((await A.client.req('PATCH', b, { enabled: false })).json.enabled, false);
  await q(`UPDATE report_schedules SET next_run_at = now() - interval '3 days' WHERE id = $1`, [made.id]);
  const resumed = await A.client.req('PATCH', b, { enabled: true });
  assert.ok(new Date(resumed.json.nextRunAt).getTime() > Date.now(), 'the missed slot is not replayed');
  // Recipients: the list is replaced, at least one is needed, members only.
  assert.equal((await A.client.req('PATCH', b, { recipients: [] })).status, 400);
  assert.equal((await A.client.req('PATCH', b, { recipients: [B.userId] })).status, 400);
  const only = await A.client.req('PATCH', b, { recipients: [memberA.userId] });
  assert.deepEqual(only.json.recipients.map((r: { email: string }) => r.email), [memberA.email]);
  const audit = (await q(`SELECT action FROM audit_log WHERE organization_id = $1 AND target = $2 ORDER BY ts`, [A.orgId, made.id])).rows.map((r) => r.action);
  assert.ok(audit.includes('report_schedule.create') && audit.filter((a) => a === 'report_schedule.update').length >= 5, audit.join());
});

test('a due schedule sends one mail per recipient, in their language, with the figures and the unsubscribe link, then moves to the next slot', async () => {
  // The language the dashboard saves on the account (shared with alerts); A never saved one, so A reads English.
  assert.equal((await memberA.client.req('PUT', '/api/v1/me/language', { language: 'fr' })).status, 200);
  assert.equal((await memberA.client.req('GET', '/api/v1/me')).json.user.language, 'fr');
  assert.equal((await A.client.req('GET', '/api/v1/me')).json.user.language, null);
  // Three signups three days ago and two in the week before, for the change.
  const insert = (daysAgo: number, n: number) => q(
    `INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, environment, props)
     SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - ($3 || ' days')::interval + (g || ' minutes')::interval, now(), 'signup', 'u' || g, 'prod', '{}'::jsonb FROM generate_series(1, $4::int) g`, [projectId, A.orgId, String(daysAgo), n]);
  await insert(2.5, 3);
  const did = await dashboard(A.client, projectId, [TRENDS]);
  // The funnel with no step is refused when saved; put it in by hand, as an old version of the dashboard could have left it.
  await q(`UPDATE dashboards SET widgets = widgets || $2::jsonb WHERE id = $1`, [did, JSON.stringify([{ id: 'w-bad', title: 'Broken funnel', type: 'funnel', params: { steps: [], filters: { lastDays: 7 } } }])]);
  const made = (await create(did, { recipients: [A.userId, memberA.userId] })).json;
  await makeDue(made.id);
  const before = mails.length;
  assert.equal(await svc.tick(), 1);
  const en = mailsTo(A.email, before), fr = mailsTo(memberA.email, before);
  assert.equal(en.length, 1);
  assert.equal(fr.length, 1);
  assert.match(en[0].subject, /^.+: report for /);
  assert.match(fr[0].subject, /: rapport /);
  assert.ok(en[0].html!.includes('Signups') && en[0].html!.includes('Unavailable: this widget could not be computed'), 'the failing widget is marked, the other goes out');
  assert.ok(fr[0].html!.includes('Indisponible') && fr[0].html!.includes('Ouvrir le tableau de bord'));
  assert.ok(!/<script/i.test(en[0].html!));
  assert.match(en[0].text, /Signups\n\s+signup: 3/, 'the headline value is in the text part');
  assert.ok(en[0].html!.includes(`/dashboards/${did}?org=${A.orgId}&amp;project=${projectId}`));
  const unsub = en[0].headers!['List-Unsubscribe'];
  assert.match(unsub, /^<http.*\/api\/v1\/report-unsubscribe\?token=[\w.-]+>$/);
  assert.equal(en[0].headers!['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.notEqual(unsub, fr[0].headers!['List-Unsubscribe'], 'one link per recipient');
  const after = await row(made.id);
  assert.ok(after.next_run_at > new Date(), 'moved to the next slot');
  assert.equal(after.last_error, null);
  assert.ok(after.last_sent_at);
  assert.deepEqual((await deliveries(made.id)).map((d) => d.state), ['sent', 'sent']);
  // Same slot again: nothing more is sent.
  assert.equal(await svc.tick(), 0);
  assert.equal(mails.length, before + 2);
});

test('exactly once: two instances ticking at the same moment send each person one mail', async () => {
  const prisma = h.app.get(PrismaService, { strict: false });
  const second = new ScheduledReportsService(prisma, h.app.get(AuditService, { strict: false }), h.app.get(MailerService, { strict: false }), h.app.get(AnalyticsService, { strict: false }), h.app.get<ModuleGate>(MODULE_GATE), h.app.get(Restrictions, { strict: false }));
  const did = await dashboard();
  const ids = [(await create(did, { recipients: [A.userId, memberA.userId, viewerA.userId] })).json.id, (await create(did, { recipients: [A.userId] })).json.id];
  for (const id of ids) await makeDue(id);
  const before = mails.length;
  await Promise.all([svc.tick(), second.tick(), svc.tick(), second.tick()]);
  const sent = mails.slice(before);
  assert.equal(sent.length, 4, sent.map((m) => m.to).join());
  assert.equal(sent.filter((m) => m.to === A.email).length, 2, 'one per schedule');
  assert.equal(sent.filter((m) => m.to === viewerA.email).length, 1);
  for (const id of ids) assert.ok((await row(id)).next_run_at > new Date());
});

test('after a crash in the middle: who already got the report is skipped, who was claimed but not sent gets it once', async () => {
  const did = await dashboard();
  const made = (await create(did, { recipients: [A.userId, memberA.userId, viewerA.userId] })).json;
  await makeDue(made.id);
  const slot = (await row(made.id)).next_run_at as Date;
  // The first instance had sent to A, and had claimed memberA (pending, not sent) when it died.
  await q(`INSERT INTO report_deliveries (schedule_id, slot, user_id, organization_id, state, attempts) VALUES ($1,$2,$3,$5,'sent',1), ($1,$2,$4,$5,'pending',0)`, [made.id, slot, A.userId, memberA.userId, A.orgId]);
  const before = mails.length;
  await svc.tick();
  const sent = mails.slice(before).map((m) => m.to).sort();
  assert.deepEqual(sent, [memberA.email, viewerA.email].sort());
  assert.deepEqual((await deliveries(made.id)).map((d) => d.state), ['sent', 'sent', 'sent']);
  assert.ok((await row(made.id)).next_run_at > new Date());
});

test('a failing mail does not stop the others: it is retried after a gap, and given up after the last attempt', async () => {
  const did = await dashboard();
  const made = (await create(did, { recipients: [A.userId, memberA.userId] })).json;
  await makeDue(made.id);
  const before = mails.length;
  failures.set(memberA.email, 1);
  await svc.tick();
  assert.equal(mails.slice(before).filter((m) => m.to === A.email).length, 1, 'the other recipient got it');
  assert.equal(mailsTo(memberA.email, before).length, 0);
  let s = await row(made.id);
  assert.equal(s.last_error, 'send_failed');
  assert.ok(s.next_run_at < new Date(), 'the slot is still open');
  assert.equal(await svc.tick(), 1, 'due again');
  assert.equal(mailsTo(memberA.email, before).length, 0, 'not before the gap has passed');
  const later = new Date(Date.now() + RETRY_GAP_MS + 1000);
  await svc.tick(later);
  assert.equal(mailsTo(memberA.email, before).length, 1, 'retried after the gap');
  assert.equal(mailsTo(A.email, before).length, 1, 'and the first recipient is not sent to again');
  s = await row(made.id);
  assert.equal(s.last_error, null);
  assert.ok(s.next_run_at > later);
  // A recipient that never works: MAX_ATTEMPTS attempts, then the slot closes.
  const dead = (await create(did, { recipients: [A.userId, viewerA.userId] })).json;
  await makeDue(dead.id);
  failures.set(viewerA.email, 99);
  const mark = mails.length;
  let at = new Date();
  for (let i = 0; i < MAX_ATTEMPTS + 2; i++) { await svc.tick(at); at = new Date(at.getTime() + RETRY_GAP_MS + 1000); }
  failures.delete(viewerA.email);
  assert.equal(mailsTo(viewerA.email, mark).length, 0);
  assert.equal(mailsTo(A.email, mark).length, 1);
  const d = (await deliveries(dead.id)).find((x) => x.user_id === viewerA.userId);
  assert.deepEqual([d.state, d.attempts], ['failed', MAX_ATTEMPTS]);
  s = await row(dead.id);
  assert.equal(s.last_error, 'send_failed');
  assert.ok(s.next_run_at > new Date(), 'closed: the next slot is the next one');
});

test('a lost module sends nothing and does not queue a stale report; a slot that is more than a day late is dropped', async () => {
  const did = await dashboard();
  const a = (await create(did, { recipients: [A.userId] })).json;
  await makeDue(a.id);
  denied.add(A.orgId);
  const before = mails.length;
  try { await svc.tick(); } finally { denied.delete(A.orgId); }
  assert.equal(mails.length, before, 'no mail without the module');
  let s = await row(a.id);
  assert.equal(s.last_error, 'module_required');
  assert.ok(s.next_run_at > new Date(), 'the slot was skipped, so it is not sent when the module comes back');
  assert.equal((await A.client.req('GET', base(projectId, did))).json[0].lastError, 'module_required', 'the dashboard can show why');
  assert.equal(await svc.tick(), 0);
  assert.equal(mails.length, before);
  // Late.
  const late = (await create(did, { recipients: [A.userId] })).json;
  await setNext(late.id, '25 hours');
  await svc.tick();
  assert.equal(mails.length, before, `a slot later than ${LATE_MS / 3_600_000} h is dropped`);
  s = await row(late.id);
  assert.equal(s.last_error, 'missed');
  assert.ok(s.next_run_at > new Date());
  // Just inside the limit it still goes out.
  const edge = (await create(did, { recipients: [A.userId] })).json;
  await setNext(edge.id, '23 hours');
  await svc.tick();
  assert.equal(mails.length, before + 1);
});

test('paused schedules, unsubscribed people, people who left the organization and empty dashboards do not get mail', async () => {
  const did = await dashboard();
  const paused = (await create(did, { recipients: [A.userId], enabled: false })).json;
  await makeDue(paused.id);
  const before = mails.length;
  await svc.tick();
  assert.equal(mails.length, before, 'paused');
  assert.ok((await row(paused.id)).next_run_at < new Date(), 'and left alone');
  // A person who left the organization (membership removed) is skipped; with nobody left the slot closes with a reason.
  const leaver = await invite('member');
  const s = (await create(did, { recipients: [leaver.userId] })).json;
  await q('DELETE FROM memberships WHERE user_id = $1 AND organization_id = $2', [leaver.userId, A.orgId]);
  assert.deepEqual((await A.client.req('GET', base(projectId, did))).json.find((x: { id: string }) => x.id === s.id).recipients, [], 'not shown any more');
  await makeDue(s.id);
  const afterInvite = mails.length; // the invitation itself went through the same mailer
  await svc.tick();
  assert.equal(mailsTo(leaver.email, afterInvite).length, 0);
  assert.equal((await row(s.id)).last_error, 'no_recipients');
  // An empty dashboard has nothing to send.
  const empty = await dashboard(A.client, projectId, []);
  const e = (await create(empty, { recipients: [A.userId] })).json;
  await makeDue(e.id);
  const mark = mails.length;
  await svc.tick();
  assert.equal(mails.length, mark);
  assert.equal((await row(e.id)).last_error, 'dashboard_empty');
  assert.ok((await row(e.id)).next_run_at > new Date());
});

test('unsubscribe: a link opened by a scanner changes nothing, the button does, twice is fine, edited or unknown links are refused, the next report skips them', async () => {
  const did = await dashboard();
  const made = (await create(did, { recipients: [A.userId, memberA.userId] })).json;
  const token = signUnsubscribe({ orgId: A.orgId, scheduleId: made.id, userId: memberA.userId });
  const url = `/api/v1/report-unsubscribe?token=${token}`;
  const anon = new Client(h.base);
  const page = await anon.req('GET', url);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<form method="post"') && page.text.includes('Se désabonner'), 'confirmation page in the language of the person (fr)');
  assert.ok(!/<script/i.test(page.text));
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal((await q('SELECT unsubscribed_at FROM report_recipients WHERE schedule_id=$1 AND user_id=$2', [made.id, memberA.userId])).rows[0].unsubscribed_at, null, 'GET changed nothing');
  // The mail client's one-click: a POST with the RFC 8058 body, no session, no CSRF token.
  const post = await fetch(h.base + url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
  assert.equal(post.status, 200, await post.text());
  assert.ok((await q('SELECT unsubscribed_at FROM report_recipients WHERE schedule_id=$1 AND user_id=$2', [made.id, memberA.userId])).rows[0].unsubscribed_at);
  assert.equal((await anon.req('POST', url)).status, 200, 'second time: same state');
  assert.ok((await anon.req('GET', url)).text.includes('déjà désabonné'));
  const view = (await A.client.req('GET', base(projectId, did))).json[0].recipients;
  assert.deepEqual(view.map((r: { email: string; unsubscribed: boolean }) => [r.email, r.unsubscribed]).sort(), [[A.email, false], [memberA.email, true]].sort());
  // Saving the list again does not subscribe them again.
  await A.client.req('PATCH', `${base(projectId, did)}/${made.id}`, { recipients: [A.userId, memberA.userId] });
  assert.equal((await A.client.req('GET', base(projectId, did))).json[0].recipients.find((r: { email: string }) => r.email === memberA.email).unsubscribed, true);
  await makeDue(made.id);
  const before = mails.length;
  await svc.tick();
  assert.deepEqual(mails.slice(before).map((m) => m.to), [A.email]);
  // Links that are not ours.
  const [body, mac] = token.split('.');
  const swapped = Buffer.from(Buffer.from(body, 'base64url').toString().replace(memberA.userId, A.userId)).toString('base64url');
  for (const bad of [`${body}.${mac.slice(0, -2)}`, `${swapped}.${mac}`, 'garbage', '', `${token}.x`]) {
    assert.equal((await anon.req('GET', `/api/v1/report-unsubscribe?token=${bad}`)).status, 404, bad);
    assert.equal((await anon.req('POST', `/api/v1/report-unsubscribe?token=${bad}`)).status, 404, bad);
  }
  assert.equal((await anon.req('GET', '/api/v1/report-unsubscribe')).status, 404, 'no token');
  assert.equal((await q('SELECT unsubscribed_at FROM report_recipients WHERE schedule_id=$1 AND user_id=$2', [made.id, A.userId])).rows[0].unsubscribed_at, null, 'the other person is untouched');
  // The schedule is deleted: the old link points at nothing.
  assert.equal((await A.client.req('DELETE', `${base(projectId, did)}/${made.id}`)).status, 204);
  assert.equal((await anon.req('POST', url)).status, 404);
});

test('e-mail addresses of other members are shown to administrators only: everyone else gets them masked, and their own in full', async () => {
  const did = await dashboard();
  const made = (await create(did)).json;
  const mask = (e: string) => `${e[0]}***${e.slice(e.lastIndexOf('@'))}`;
  const emails = (rows: { email: string }[]) => rows.map((r) => r.email).sort();
  const b = base(projectId, did);
  // The owner sees everything.
  assert.deepEqual(emails((await A.client.req('GET', `${b}/candidates`)).json), [A.email, memberA.email, viewerA.email].sort());
  assert.deepEqual(emails((await A.client.req('GET', b)).json[0].recipients), [A.email, memberA.email].sort());
  // A member sees the owner's address masked and their own in full, in the candidates, the list and the answer of a write.
  const wanted = [mask(A.email), memberA.email, mask(viewerA.email)].sort();
  assert.deepEqual(emails((await memberA.client.req('GET', `${b}/candidates`)).json), wanted);
  assert.deepEqual(emails((await memberA.client.req('GET', b)).json[0].recipients), [mask(A.email), memberA.email].sort());
  const patched = await memberA.client.req('PATCH', `${b}/${made.id}`, { hour: 9 });
  assert.equal(patched.status, 200, patched.text);
  assert.deepEqual(emails(patched.json.recipients), [mask(A.email), memberA.email].sort());
  const mine = await memberA.client.req('POST', b, { ...SCHEDULE, recipients: [A.userId, memberA.userId] });
  assert.equal(mine.status, 201, mine.text);
  assert.deepEqual(emails(mine.json.recipients), [mask(A.email), memberA.email].sort());
  // Masked addresses are only for display: the ids are what a schedule is saved with, and the mails still go to the real addresses.
  await makeDue(made.id);
  const before = mails.length;
  await svc.tick();
  assert.deepEqual(mails.slice(before).map((m) => m.to).sort(), [A.email, memberA.email].sort());
});

test('an opt-out belongs to the dashboard: removing and adding the person again, another schedule, or a recreated schedule do not subscribe them; ticking their own box does', async () => {
  const did = await dashboard();
  const other = await dashboard();
  const b = base(projectId, did);
  const s1 = (await create(did)).json;
  const unsub = (scheduleId: string, userId: string) => new Client(h.base).req('POST', `/api/v1/report-unsubscribe?token=${signUnsubscribe({ orgId: A.orgId, scheduleId, userId })}`);
  assert.equal((await unsub(s1.id, memberA.userId)).status, 200);
  const state = async (c: Client, path: string, i = 0) => (await c.req('GET', path)).json[i].recipients.find((r: { userId: string }) => r.userId === memberA.userId)?.unsubscribed;
  // Removed, then added back by the owner.
  assert.equal((await A.client.req('PATCH', `${b}/${s1.id}`, { recipients: [A.userId] })).status, 200);
  assert.equal((await A.client.req('PATCH', `${b}/${s1.id}`, { recipients: [A.userId, memberA.userId] })).status, 200);
  assert.equal(await state(A.client, b), true, 'still unsubscribed after being removed and added back');
  // Another schedule of the same dashboard, then a recreated one.
  const s2 = (await create(did)).json;
  assert.equal(s2.recipients.find((r: { userId: string }) => r.userId === memberA.userId).unsubscribed, true);
  for (const id of [s1.id, s2.id]) assert.equal((await A.client.req('DELETE', `${b}/${id}`)).status, 204);
  const s3 = (await create(did)).json;
  assert.equal(s3.recipients.find((r: { userId: string }) => r.userId === memberA.userId).unsubscribed, true, 'the opt-out outlives the schedule it came from');
  // Not sent to them.
  await makeDue(s3.id);
  const before = mails.length;
  await svc.tick();
  assert.deepEqual(mails.slice(before).map((m) => m.to), [A.email]);
  // Another dashboard is not affected.
  assert.equal((await create(other)).json.recipients.find((r: { userId: string }) => r.userId === memberA.userId).unsubscribed, false);
  // The person themself ticks their own box when creating a schedule: subscribed again, for this dashboard only.
  const back = await memberA.client.req('POST', b, { ...SCHEDULE, recipients: [memberA.userId] });
  assert.equal(back.status, 201, back.text);
  assert.equal(back.json.recipients[0].unsubscribed, false);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_optouts WHERE dashboard_id = $1 AND user_id = $2', [did, memberA.userId])).rows[0].n, 0);
  assert.equal((await create(did, { recipients: [memberA.userId] })).json.recipients[0].unsubscribed, false);
  // Deleting the dashboard takes the opt-outs along.
  await unsub(back.json.id, memberA.userId);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_optouts WHERE dashboard_id = $1', [did])).rows[0].n, 1);
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${projectId}/dashboards/${did}`)).status, 204);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_optouts WHERE dashboard_id = $1', [did])).rows[0].n, 0);
});

test('editing cannot bring the next report closer than the gap after the last one: a new time or a resume right after a send waits', async () => {
  const did = await dashboard();
  const made = (await create(did, { recipients: [A.userId], frequency: 'weekly', weekday: 1, hour: 8, timeZone: 'UTC' })).json;
  const b = `${base(projectId, did)}/${made.id}`;
  await q(`UPDATE report_schedules SET last_sent_at = date_trunc('milliseconds', now()) WHERE id = $1`, [made.id]);
  const tomorrow = new Date(Date.now() + 86_400_000).getUTCDay() || 7;
  const floor = Date.now() + 6 * 86_400_000 - 5000;
  const moved = await A.client.req('PATCH', b, { weekday: tomorrow, hour: 12 });
  assert.equal(moved.status, 200, moved.text);
  assert.ok(new Date(moved.json.nextRunAt).getTime() >= floor, `a report went out just now: ${moved.json.nextRunAt}`);
  assert.equal(new Date(moved.json.nextRunAt).getUTCDay() || 7, tomorrow, 'still on the chosen day');
  // Hopping from time to time does not get around it, and neither does pausing and resuming.
  for (const hour of [13, 14, 15]) assert.ok(new Date((await A.client.req('PATCH', b, { hour })).json.nextRunAt).getTime() >= floor);
  await A.client.req('PATCH', b, { enabled: false });
  assert.ok(new Date((await A.client.req('PATCH', b, { enabled: true })).json.nextRunAt).getTime() >= floor);
  // A report sent long ago is not in the way, and a schedule that never sent is not either.
  await q(`UPDATE report_schedules SET last_sent_at = now() - interval '30 days' WHERE id = $1`, [made.id]);
  assert.ok(new Date((await A.client.req('PATCH', b, { hour: 16 })).json.nextRunAt).getTime() <= Date.now() + 7 * 86_400_000 + 1000);
  await q(`UPDATE report_schedules SET last_sent_at = NULL WHERE id = $1`, [made.id]);
  assert.ok(new Date((await A.client.req('PATCH', b, { hour: 17 })).json.nextRunAt).getTime() <= Date.now() + 7 * 86_400_000 + 1000);
  // Monthly: 27 days.
  const monthly = (await create(did, { recipients: [A.userId], frequency: 'monthly', weekday: null, hour: 8, timeZone: 'UTC' })).json;
  await q(`UPDATE report_schedules SET last_sent_at = date_trunc('milliseconds', now()) WHERE id = $1`, [monthly.id]);
  const m = await A.client.req('PATCH', `${base(projectId, did)}/${monthly.id}`, { hour: 9 });
  assert.ok(new Date(m.json.nextRunAt).getTime() >= Date.now() + 27 * 86_400_000 - 5000, m.json.nextRunAt);
});

test('the test mail goes to the signed-in person only, marked as a test, touches no schedule, is limited, and needs a session', async () => {
  const did = await dashboard();
  const made = (await create(did)).json;
  const next = (await row(made.id)).next_run_at;
  const before = mails.length;
  const r = await memberA.client.req('POST', `${base(projectId, did)}/test`, { frequency: 'monthly', timeZone: 'Europe/Paris' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.sent, true);
  const sent = mails.slice(before);
  assert.deepEqual(sent.map((m) => m.to), [memberA.email]);
  assert.ok(sent[0].subject.startsWith('[Test] '));
  assert.ok(sent[0].html!.includes('e-mail de test'), 'in the language of the person');
  assert.equal(sent[0].headers, undefined, 'no unsubscribe header: nothing is scheduled by a test');
  assert.deepEqual((await row(made.id)).next_run_at, next);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_deliveries WHERE schedule_id = $1', [made.id])).rows[0].n, 0);
  assert.equal((await A.client.req('POST', `${base(projectId, did)}/test`, { frequency: 'yearly' })).status, 400);
  assert.equal((await A.client.req('POST', `${base(projectId, did)}/test`, { timeZone: 'Nowhere/Land' })).status, 400);
  assert.equal((await A.client.req('POST', `${base(projectId, did)}/test`, {})).status, 200, 'defaults: weekly, UTC');
  // API keys have no mailbox: refused.
  const key = (await A.client.req('POST', `/api/v1/projects/${projectId}/api-keys`, { name: 'rep', scopes: ['read', 'write'] })).json as { secret: string };
  const keyClient = new Client(h.base, { authorization: `Bearer ${key.secret}` });
  const viaKey = await keyClient.req('POST', `${base(projectId, did)}/test`, {});
  assert.equal(viaKey.status, 403, viaKey.text);
  // The same for every other route: they list members' addresses, so a key (even a read one) gets nothing.
  const b = base(projectId, did);
  for (const [method, path, body] of [['GET', b], ['GET', `${b}/candidates`], ['POST', b, { ...SCHEDULE, recipients: [A.userId] }], ['PATCH', `${b}/${made.id}`, { enabled: false }], ['DELETE', `${b}/${made.id}`]] as const) {
    assert.equal((await keyClient.req(method, path, body)).status, 403, `key ${method} ${path}`);
  }
  assert.equal((await row(made.id)).enabled, true, 'nothing was changed by the key');
  // Five per ten minutes and person: the sixth is refused with a Retry-After.
  const tester = await invite('member');
  const spam = await dashboard();
  const answers: number[] = [];
  let last: { headers: Headers } | undefined;
  for (let i = 0; i < 7; i++) { const x = await tester.client.req('POST', `${base(projectId, spam)}/test`, {}); answers.push(x.status); last = x; }
  assert.deepEqual(answers, [200, 200, 200, 200, 200, 429, 429]);
  assert.ok(Number(last!.headers.get('retry-after')) > 0);
  assert.equal(mails.filter((m) => m.to === tester.email && m.subject.startsWith('[Test] ')).length, 5);
});

// ---- what each recipient may see (module custom_roles) ----

const SECRET = 'zebra-secret-plan';
const roleOf = async (removed: string[], baseRole = 'member') => {
  const r = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/custom-roles`, { name: `rep-${randomUUID().slice(0, 8)}`, baseRole, removed });
  assert.equal(r.status, 201, r.text);
  return r.json.id as string;
};
const assignOrg = async (userId: string, customRoleId: string | null) => assert.equal((await A.client.req('PUT', `/api/v1/organizations/${A.orgId}/members/${userId}/custom-role`, { customRoleId })).status, 200);
const assignProject = async (userId: string, customRoleId: string | null) => assert.equal((await A.client.req('PUT', `/api/v1/projects/${projectId}/members/${userId}/custom-role`, { customRoleId })).status, 200);
/** A plain widget, a breakdown that lists the secret value, a property filter on it, and a filter by a fixed cohort that names a user. */
async function personalDashboard(): Promise<string> {
  await q(`INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, environment, props)
    SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - interval '2 days' + (g || ' minutes')::interval, now(), 'signup', 'zebra-user-' || g, 'prod', jsonb_build_object('plan', $3::text) FROM generate_series(1, 4) g`, [projectId, A.orgId, SECRET]);
  const cohort = await A.client.req('POST', `/api/v1/projects/${projectId}/cohorts`, { name: `vip-${randomUUID().slice(0, 6)}`, kind: 'static', distinctIds: ['zebra-user-1'] });
  assert.equal(cohort.status, 201, cohort.text);
  const series = [{ id: 'A', event: 'signup', math: 'total' }];
  return dashboard(A.client, projectId, [
    { title: 'All signups', type: 'trends', params: { interval: 'day', series, filters: { lastDays: 30 } } },
    { title: 'By plan', type: 'trends', params: { interval: 'day', series, breakdown: { property: 'plan' }, filters: { lastDays: 30 } } },
    { title: 'Zebra plan only', type: 'trends', params: { interval: 'day', series, filters: { lastDays: 30, properties: [{ key: 'plan', op: 'eq', value: SECRET }] } } },
    { title: 'VIP cohort', type: 'trends', params: { interval: 'day', series, filters: { lastDays: 30, cohortIds: [cohort.json.id] } } },
  ]);
}
const DENIED_EN = 'Not available for your role: this widget shows personal data.';
/** The four widgets of personalDashboard as a recipient reads them in the text part. */
function sees(mail: Mail) {
  const block = (title: string) => mail.text.split('\n\n').find((b) => b.startsWith(`${title}\n`)) ?? '';
  return { all: block('All signups'), byPlan: block('By plan'), filtered: block('Zebra plan only'), cohort: block('VIP cohort') };
}
function assertFull(mail: Mail, who: string) {
  const s = sees(mail);
  assert.match(s.byPlan, new RegExp(`${SECRET} ?: [1-9]`), `${who}: the breakdown lists the value`);
  assert.match(s.filtered, /signup ?: [1-9]/, `${who}: the filtered widget has its figure`);
  assert.match(s.cohort, /signup ?: [1-9]/, `${who}: the cohort widget has its figure`);
  assert.ok(!mail.text.includes('Not available for your role'), who);
}
function assertRestricted(mail: Mail, who: string, deniedText = DENIED_EN) {
  const s = sees(mail);
  assert.match(s.all, /signup ?: \d+/, `${who}: a widget without personal data still has its figures`);
  for (const [name, block] of [['breakdown', s.byPlan], ['property filter', s.filtered], ['cohort', s.cohort]]) {
    assert.equal(block.split('\n').slice(1).join('\n').trim(), deniedText, `${who}: the ${name} widget is a single line`);
  }
  assert.ok(!mail.text.includes(SECRET) && !mail.html!.includes(SECRET), `${who}: the property value appears nowhere`);
  assert.ok(mail.html!.includes(deniedText), `${who}: the HTML part says why`);
}

test('each recipient gets what their own custom role shows in the dashboard: no breakdown, property filter or naming cohort without view_personal_data', async () => {
  const did = await personalDashboard();
  const noPersonal = await roleOf(['view_personal_data']);
  const restricted = await invite('member');
  await assignOrg(restricted.userId, noPersonal);
  assert.equal((await restricted.client.req('PUT', '/api/v1/me/language', { language: 'fr' })).status, 200);
  // The organization's custom role restricts, but the project's assignment replaces it there: full report on this project.
  const liftedOnProject = await invite('member');
  await assignOrg(liftedOnProject.userId, noPersonal);
  assert.equal((await A.client.req('PUT', `/api/v1/projects/${projectId}/members/${liftedOnProject.userId}`, { role: 'member' })).status, 200);
  // The reverse: no custom role on the organization, a restricting one on this project.
  const restrictedOnProject = await invite('member');
  await assignProject(restrictedOnProject.userId, noPersonal);
  // A custom role that removes something else keeps the data.
  const noReplays = await invite('member');
  await assignOrg(noReplays.userId, await roleOf(['view_replays', 'export_data']));
  const people = [A, memberA, restricted, liftedOnProject, restrictedOnProject, noReplays];
  const made = (await create(did, { recipients: people.map((p) => p.userId) })).json;
  await makeDue(made.id);
  // Each distinct restriction runs the widgets once: unrestricted (A, memberA, liftedOnProject), no personal data (restricted,
  // restrictedOnProject), no replays nor export (noReplays). A trends widget runs twice (period and previous period); a refused one
  // stops at the first run, before any query.
  const analytics = h.app.get(AnalyticsService, { strict: false });
  const run = analytics.run.bind(analytics);
  let calls = 0;
  analytics.run = (async (...args: Parameters<typeof run>) => { calls++; return run(...args); }) as typeof analytics.run;
  const before = mails.length;
  try { assert.equal(await svc.tick(), 1); } finally { analytics.run = run; }
  assert.equal(calls, 2 * (4 * 2) + (2 + 3), 'the widgets run once per distinct restriction, not once per person');
  for (const p of [A, memberA, liftedOnProject, noReplays]) assertFull(mailsTo(p.email, before)[0], p.email);
  assertRestricted(mailsTo(restricted.email, before)[0], 'organization role', 'Non disponible pour votre rôle : ce widget montre des données personnelles.');
  assertRestricted(mailsTo(restrictedOnProject.email, before)[0], 'project role');
  assert.equal(mails.length - before, people.length);
  assert.equal((await row(made.id)).last_error, null);
});

test('the role is read when the mail goes out: a role deleted or changed after the schedule was saved applies to the next report', async () => {
  const did = await personalDashboard();
  const first = await roleOf(['view_personal_data']);
  const x = await invite('member');
  await assignOrg(x.userId, first);
  const made = (await create(did, { recipients: [x.userId] })).json;
  // Deleted with its members moved to a built-in role: the next report has everything that role shows.
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/custom-roles/${first}?replaceWith=viewer`)).status, 204);
  await makeDue(made.id);
  let before = mails.length;
  await svc.tick();
  assertFull(mailsTo(x.email, before)[0], 'after the role was deleted');
  // Given a restricting role afterwards: the next slot is restricted.
  await assignOrg(x.userId, await roleOf(['view_personal_data'], 'viewer'));
  await q('UPDATE report_schedules SET next_run_at = date_trunc(\'milliseconds\', now() - interval \'1 hour\'), last_sent_at = NULL WHERE id = $1', [made.id]);
  before = mails.length;
  await svc.tick();
  assertRestricted(mailsTo(x.email, before)[0], 'after a restricting role was given');
});

test('a custom role the server cannot read gives the strictest report, not the full one and not nothing', async () => {
  const did = await personalDashboard();
  const x = await invite('member');
  await assignOrg(x.userId, await roleOf(['manage_flags']));
  const made = (await create(did, { recipients: [x.userId] })).json;
  await makeDue(made.id);
  const resolver = h.app.get<CustomRoleResolver>(CUSTOM_ROLES, { strict: false });
  const resolve = resolver.resolve;
  resolver.resolve = async () => null;
  const before = mails.length;
  try { await svc.tick(); } finally { resolver.resolve = resolve; }
  assertRestricted(mailsTo(x.email, before)[0], 'unreadable role');
});

test('a recipient removed from the organization while the report runs gets nothing; with nobody left the slot closes with a reason', async () => {
  const did = await personalDashboard();
  const stays = await invite('member');
  const leaves = await invite('member');
  const both = (await create(did, { recipients: [stays.userId, leaves.userId] })).json;
  const alone = (await create(did, { recipients: [leaves.userId] })).json;
  // The list of recipients is read, then the person is removed before their mail is built: the check at send time catches it.
  const target = svc as unknown as { activeTargets: (orgId: string, id: string) => Promise<unknown[]> };
  const original = target.activeTargets.bind(svc);
  target.activeTargets = async (orgId, id) => {
    const list = await original(orgId, id);
    await q('DELETE FROM memberships WHERE user_id = $1 AND organization_id = $2', [leaves.userId, A.orgId]);
    return list;
  };
  const before = mails.length;
  try {
    // One schedule per tick, the person a member again before each: each run reads them in its list, then loses them.
    await makeDue(both.id);
    await svc.tick();
    await q(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, 'member')`, [leaves.userId, A.orgId]);
    await makeDue(alone.id);
    await svc.tick();
  } finally { target.activeTargets = original; }
  assert.equal(mailsTo(leaves.email, before).length, 0, 'no mail to someone who left');
  assert.equal(mailsTo(stays.email, before).length, 1);
  assert.deepEqual((await deliveries(both.id)).map((d) => d.user_id), [stays.userId], 'their delivery row is gone');
  const b = await row(both.id), a = await row(alone.id);
  assert.equal(b.last_error, null);
  assert.ok(b.next_run_at > new Date());
  assert.equal(a.last_error, 'no_recipients');
  assert.ok(a.next_run_at > new Date(), 'the slot is closed, not retried');
  assert.equal((await deliveries(alone.id)).length, 0);
});

test('the test mail follows the role of the person who asks for it', async () => {
  const did = await personalDashboard();
  const restricted = await invite('member');
  await assignOrg(restricted.userId, await roleOf(['view_personal_data']));
  const before = mails.length;
  // The role keeps edit_dashboards, so the button is there; the mail still leaves out what the role hides.
  const r = await restricted.client.req('POST', `${base(projectId, did)}/test`, {});
  assert.equal(r.status, 200, r.text);
  assertRestricted(mailsTo(restricted.email, before)[0], 'test mail');
  const full = await memberA.client.req('POST', `${base(projectId, did)}/test`, {});
  assert.equal(full.status, 200, full.text);
  const mine = mailsTo(memberA.email, before)[0];
  assert.ok(mine.text.includes(SECRET), 'a member without a custom role sees the breakdown');
});

test('deleting the dashboard takes its schedules, recipients and deliveries with it', async () => {
  const did = await dashboard();
  const made = (await create(did)).json;
  await makeDue(made.id);
  await svc.tick();
  assert.equal((await q('SELECT count(*)::int AS n FROM report_deliveries WHERE schedule_id = $1', [made.id])).rows[0].n, 2);
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${projectId}/dashboards/${did}`)).status, 204);
  for (const t of ['report_schedules WHERE id', 'report_recipients WHERE schedule_id', 'report_deliveries WHERE schedule_id']) assert.equal((await q(`SELECT count(*)::int AS n FROM ${t} = $1`, [made.id])).rows[0].n, 0, t);
});

test('tenant isolation in the database: the app role sees only the rows of the organization it is working for', async () => {
  const did = await dashboard();
  const made = (await create(did)).json;
  const prisma = h.app.get(PrismaService, { strict: false });
  assert.equal((await prisma.withOrg(B.orgId, (tx) => tx.reportSchedule.count({ where: { id: made.id } }))), 0);
  assert.equal((await prisma.withOrg(A.orgId, (tx) => tx.reportSchedule.count({ where: { id: made.id } }))), 1);
  assert.equal((await prisma.withOrg(B.orgId, (tx) => tx.reportRecipient.count({ where: { scheduleId: made.id } }))), 0);
  assert.equal((await prisma.withOrg(B.orgId, (tx) => tx.reportDelivery.count({ where: { scheduleId: made.id } }))), 0);
  assert.equal((await prisma.reportSchedule.count({ where: { id: made.id } })), 0, 'no organization set: nothing');
  await assert.rejects(prisma.withOrg(B.orgId, (tx) => tx.reportSchedule.create({ data: { organizationId: A.orgId, projectId, dashboardId: did, frequency: 'weekly', weekday: 1, hour: 1, timeZone: 'UTC', nextRunAt: new Date() } })), 'cannot write into another organization');
});

test('a funnel is compared with a week whose people had the same time to finish, not the days more they have had since', async () => {
  const pid = (await A.client.req('POST', '/api/v1/projects', { name: 'rep-funnel', timezone: 'UTC' })).json.id as string;
  const H = 3_600_000, end = Math.floor(Date.now() / 86_400_000) * 86_400_000, week = 7 * 24 * H; // the period ends at midnight, less than a day ago
  const add = (name: string, did: string, at: number) => q(
    `INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, environment, props) VALUES ($1, $2, gen_random_uuid(), $3, $4, $5, 'prod', '{}'::jsonb)`, [pid, A.orgId, new Date(at).toISOString(), name, did]);
  for (const [who, last] of [['c', end], ['p', end - week]] as const) {
    await add('see', `${who}1`, last - 3 * H); await add('buy', `${who}1`, last - 2 * H); await add('see', `${who}2`, last - 3 * H);
  }
  await add('buy', 'p2', end - week + 72 * H); // three days after the end of the earlier week: nobody of this week has had that long
  const did = await dashboard(A.client, pid, [{ title: 'Checkout', type: 'funnel', params: { steps: [{ event: 'see' }, { event: 'buy' }], filters: { lastDays: 7 } } }]);
  const from = mails.length;
  assert.equal((await A.client.req('POST', `${base(pid, did)}/test`, { frequency: 'weekly', timeZone: 'UTC' })).status, 200);
  const text = mailsTo(A.email, from)[0].text;
  assert.ok(text.includes('Conversion: 50.0% (0 pts)'), text);
});
