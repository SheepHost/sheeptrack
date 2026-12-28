// Scheduled reports sent to people outside the organization (#198), against the real stack: administrators only, what an address may be,
// the confirmation mail and page (scanners, double and concurrent clicks, expired, replaced and forged links), the narrowest report,
// unsubscribing and coming back only by confirming again, the caps that keep this from mailing strangers, cascades and row security.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import './trust-proxy.js';
import { Client, grantModules, signup, start, type Harness } from '@sheeptrack/server/e2e/harness.js'; // first: it sets the environment the config reads
import { randomToken, sha256 } from '@sheeptrack/server/core/crypto.js';
import { MailerService } from '@sheeptrack/server/core/mailer.service.js';
import { INVITES_PER_ADDRESS_PER_WEEK, INVITES_PER_ORG_PER_DAY, MAX_EXTERNAL_PER_SCHEDULE } from '../scheduled-reports/external.js';
import { ScheduledReportsService } from '../scheduled-reports/scheduled-reports.service.js';
import { signExternalUnsubscribe, signUnsubscribe } from '../scheduled-reports/token.js';

interface Mail { to: string; subject: string; text: string; html?: string; headers?: Record<string, string> }
const mails: Mail[] = [];

let h: Harness;
let A: Awaited<ReturnType<typeof signup>>;
let B: Awaited<ReturnType<typeof signup>>;
let svc: ScheduledReportsService;
let projectId: string;
let memberA: { client: Client; email: string; userId: string };
let viewerA: { client: Client; email: string; userId: string };
let ipSeq = 0;
/** Each anonymous request from its own address: the public pages are rate limited per IP, which is not what these tests look at. */
const ip = () => `198.51.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}`;
const anon = () => new Client(h.base, { 'x-forwarded-for': ip() });
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);
const base = (did: string, pid = projectId) => `/api/v1/projects/${pid}/dashboards/${did}/report-schedules`;
const SCHEDULE = { frequency: 'weekly', weekday: 1, hour: 8, timeZone: 'Europe/Paris' };
const TRENDS = { title: 'All signups', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'signup', math: 'total' }], filters: { lastDays: 30 } } };
const SECRET = 'otter-secret-plan';
const ext = () => `ext-${randomUUID().slice(0, 8)}@client.example.com`;
const mailsTo = (email: string, since = 0) => mails.slice(since).filter((m) => m.to === email);
const makeDue = (id: string) => q(`UPDATE report_schedules SET next_run_at = date_trunc('milliseconds', now() - interval '1 hour'), last_sent_at = NULL WHERE id = $1`, [id]);
const schedule = async (id: string) => (await q('SELECT * FROM report_schedules WHERE id = $1', [id])).rows[0];
const externalRow = async (scheduleId: string, email: string) => (await q('SELECT * FROM report_external_recipients WHERE schedule_id = $1 AND email = $2', [scheduleId, email])).rows[0];
/** The confirmation link of the last mail sent to `email`. */
function confirmLink(email: string): string {
  const m = mailsTo(email).at(-1);
  assert.ok(m, `a confirmation mail went to ${email}`);
  const token = /report-confirm\?token=(\S+)/.exec(m.text)?.[1];
  assert.ok(token, m.text);
  return `/api/v1/report-confirm?token=${token}`;
}
const confirm = (link: string) => fetch(h.base + link, { method: 'POST', headers: { 'x-forwarded-for': ip() } });

async function dashboard(widgets: object[] = [TRENDS], client = A.client, pid = projectId): Promise<string> {
  const r = await client.req('POST', `/api/v1/projects/${pid}/dashboards`, { name: `Board ${randomUUID().slice(0, 6)}`, widgets });
  assert.equal(r.status, 201, r.text);
  return r.json.id;
}
async function invite(role: 'viewer' | 'member') {
  const inv = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/invitations`, { email: `rx-${role}-${randomUUID()}@e2e.test`, role });
  assert.equal(inv.status, 201, inv.text);
  const token = randomToken();
  await q('UPDATE invitations SET token_hash = $1 WHERE id = $2', [sha256(token), inv.json.id]);
  const client = new Client(h.base);
  assert.equal((await client.req('POST', '/api/v1/invitations/accept', { token, password: 'another long password' })).status, 200);
  const me = await client.req('GET', '/api/v1/me');
  return { client, email: me.json.user.email as string, userId: me.json.user.id as string };
}
const create = (did: string, over: object = {}, who = A.client) => who.req('POST', base(did), { ...SCHEDULE, recipients: [], ...over });
/** A schedule with only outside addresses, created by the owner, and its confirmed recipient. */
async function confirmedSchedule(widgets?: object[]) {
  const did = await dashboard(widgets);
  const email = ext();
  const made = await create(did, { externalRecipients: [email] });
  assert.equal(made.status, 201, made.text);
  assert.equal((await confirm(confirmLink(email))).status, 200);
  return { did, id: made.json.id as string, email };
}

before(async () => {
  h = await start();
  await grantModules(h, (orgId) => orgId !== B?.orgId);
  A = await signup(h.base, 'rx-a');
  B = await signup(h.base, 'rx-b');
  await q('UPDATE report_schedules SET enabled = false WHERE organization_id NOT IN ($1, $2)', [A.orgId, B.orgId]);
  projectId = (await A.client.req('POST', '/api/v1/projects', { name: 'rx', timezone: 'UTC' })).json.id;
  memberA = await invite('member');
  viewerA = await invite('viewer');
  const mailer = h.app.get(MailerService, { strict: false });
  mailer.send = async (to: string, subject: string, text: string, extras?: { html?: string; headers?: Record<string, string> }) => { mails.push({ to, subject, text, html: extras?.html, headers: extras?.headers }); };
  svc = h.app.get(ScheduledReportsService, { strict: false });
  await q(`INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, environment, props)
    SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - interval '2 days' + (g || ' minutes')::interval, now(), 'signup', 'otter-user-' || g, 'prod', jsonb_build_object('plan', $3::text) FROM generate_series(1, 4) g`, [projectId, A.orgId, SECRET]);
  await q(`INSERT INTO events (project_id, organization_id, id, ts, received_at, name, distinct_id, session_id, environment, props)
    SELECT $1::uuid, $2::uuid, gen_random_uuid(), now() - interval '2 days' + (g || ' minutes')::interval, now(), '$pageview', 'otter-user-1', 's-otter', 'prod',
      jsonb_build_object('url', CASE WHEN g % 2 = 1 THEN 'https://shop.test/pricing' ELSE 'https://shop.test/account/' || $3::text END) FROM generate_series(1, 4) g`, [projectId, A.orgId, SECRET]);
});
after(() => h?.close());
// Each test counts its own confirmation mails: the daily allowance of the organization starts afresh.
beforeEach(async () => { if (A) await q('DELETE FROM report_external_invites WHERE organization_id = $1', [A.orgId]); });

test('administrators only: a member cannot add, change, invite again or remove outside addresses, and saving members keeps them', async () => {
  const did = await dashboard();
  assert.equal((await create(did, { recipients: [memberA.userId], externalRecipients: [ext()] }, memberA.client)).status, 403);
  const email = ext();
  const made = await create(did, { recipients: [memberA.userId], externalRecipients: [email] });
  assert.equal(made.status, 201, made.text);
  const rid = made.json.externalRecipients[0].id;
  const path = `${base(did)}/${made.json.id}`;
  assert.equal((await memberA.client.req('PATCH', path, { externalRecipients: [] })).status, 403);
  // null means "not sent": it changes nothing, and it never empties the list.
  assert.equal((await memberA.client.req('PATCH', path, { externalRecipients: null })).status, 200);
  assert.equal((await externalRow(made.json.id, email))?.email, email);
  assert.equal((await create(did, { recipients: [memberA.userId], externalRecipients: [] }, memberA.client)).status, 403, 'even an empty list is an administrator\'s choice');
  assert.equal((await memberA.client.req('POST', `${path}/external-recipients/${rid}/resend`)).status, 403);
  assert.equal((await memberA.client.req('DELETE', `${path}/external-recipients/${rid}`)).status, 403);
  // A member saving the member list (or pausing) leaves the outside addresses alone.
  const saved = await memberA.client.req('PATCH', path, { recipients: [memberA.userId, A.userId], hour: 9 });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.externalRecipients.length, 1);
  // Members see that someone outside gets it, not who: the address is masked, like other members' addresses.
  const seen = saved.json.externalRecipients[0];
  assert.notEqual(seen.email, email);
  assert.equal(seen.state, 'pending');
  assert.equal((await A.client.req('GET', base(did))).json[0].externalRecipients[0].email, email);
  assert.equal((await viewerA.client.req('GET', base(did))).status, 403);
  // Another organization: nothing of A is reachable.
  for (const [m, p] of [['POST', `${path}/external-recipients/${rid}/resend`], ['DELETE', `${path}/external-recipients/${rid}`], ['PATCH', path]] as const) {
    const r = await B.client.req(m, p, m === 'PATCH' ? { externalRecipients: [] } : undefined);
    assert.ok([403, 404].includes(r.status), `${m} ${p}: ${r.status}`);
  }
  assert.equal((await A.client.req('DELETE', `${path}/external-recipients/${randomUUID()}`)).status, 404);
  assert.equal((await A.client.req('POST', `${path}/external-recipients/${randomUUID()}/resend`)).status, 404);
});

test('addresses: one plain address each, normalized and deduplicated; header injection, lists, names, members and the limit are refused', async () => {
  const did = await dashboard();
  for (const bad of ['a@b.com, c@d.com', 'a@b.com;c@d.com', 'Ann <a@b.com>', '<a@b.com>', 'a@b.com\r\nBcc: evil@x.com', 'a@b.com\nX: y', '"quoted"@b.com',
    'a b@c.com', 'a@b', 'a@exämple.com', 'ä@example.com', 'a..b@c.com', '.a@c.com', 'a.@c.com', 'a@-c.com', 'a@c.123', '', ' ', '@c.com', 'a@@c.com', `${'x'.repeat(65)}@c.com`, `a@${'d'.repeat(64)}.com`]) {
    const r = await create(did, { externalRecipients: [bad] });
    assert.equal(r.status, 400, `${JSON.stringify(bad)}: ${r.text}`);
    assert.equal(r.json.field, 'externalRecipients', bad);
  }
  assert.equal((await create(did, { externalRecipients: [42] })).status, 400);
  const member = await create(did, { externalRecipients: [memberA.email.toUpperCase()] });
  assert.equal(member.status, 400);
  assert.equal(member.json.reason, 'is_member');
  const odd = `First.Last+Reports_2%x-y@Sub-Domain.Example.CO`;
  const ok = await create(did, { externalRecipients: [odd, odd.toLowerCase(), ` ${odd} `] });
  assert.equal(ok.status, 201, ok.text);
  assert.deepEqual(ok.json.externalRecipients.map((x: { email: string }) => x.email), [odd.toLowerCase()]);
  assert.equal(mailsTo(odd.toLowerCase()).length, 1, 'one confirmation mail for the three spellings');
  const many = Array.from({ length: MAX_EXTERNAL_PER_SCHEDULE }, ext);
  assert.equal((await create(await dashboard(), { externalRecipients: many })).status, 201, 'exactly the limit');
  assert.equal((await create(await dashboard(), { externalRecipients: [...many.map((e) => `x${e}`), ext()] })).status, 400, 'one above');
  assert.equal((await create(did, { externalRecipients: [] })).status, 400, 'nobody at all');
});

test('the confirmation mail says who invites and to what, in a fixed plain-text template; nothing else is sent before the confirmation', async () => {
  // Names written by users go into the mail: line breaks cannot add a header or a line, and only one link is in it.
  await q(`UPDATE organizations SET name = $2 WHERE id = $1`, [A.orgId, 'Agency\r\nBcc: evil@x.com']);
  try {
    const did = await dashboard();
    const email = ext();
    const before = mails.length;
    const made = await create(did, { externalRecipients: [email] });
    assert.equal(made.status, 201, made.text);
    const sent = mails.slice(before);
    assert.deepEqual(sent.map((m) => m.to), [email], 'only the confirmation mail, to that address only');
    const m = sent[0];
    assert.equal(m.subject, 'Confirm that you want to receive a SheepTrack report');
    assert.equal(m.headers, undefined);
    assert.ok(m.text.includes('Agency Bcc: evil@x\u2024com'), 'the name is kept on one line, and its address cannot be clicked');
    assert.ok(!/\r|\nBcc:/.test(m.text));
    assert.equal(m.text.match(/https?:\/\//g)?.length, 1, 'a single link');
    assert.ok(m.text.includes('weekly report') && m.text.includes('Nothing will be sent until you confirm'));
    assert.equal(made.json.externalRecipients[0].state, 'pending');
    const audit = (await q(`SELECT metadata FROM audit_log WHERE organization_id = $1 AND action = 'report_schedule.external_add' AND target = $2`, [A.orgId, made.json.id])).rows;
    assert.deepEqual(audit.map((a) => a.metadata.email), [email]);
    // Due before the confirmation: nobody to send to yet, and the schedule says why.
    await makeDue(made.json.id);
    const mark = mails.length;
    await svc.tick();
    assert.equal(mails.length, mark);
    assert.equal((await schedule(made.json.id)).last_error, 'waiting_confirmation');
  } finally { await q(`UPDATE organizations SET name = 'rx-a' WHERE id = $1`, [A.orgId]); }
});

test('confirmation page: a scanner changes nothing, the button confirms once, concurrent clicks confirm once, other links are refused', async () => {
  const did = await dashboard();
  const email = ext();
  const made = (await create(did, { externalRecipients: [email] })).json;
  const link = confirmLink(email);
  const page = await anon().req('GET', link);
  assert.equal(page.status, 200);
  assert.ok(page.text.includes('<form method="post"') && page.text.includes('weekly report'));
  assert.ok(!/<script/i.test(page.text) && !page.text.includes(SECRET));
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal((await externalRow(made.id, email)).state, 'pending', 'GET changed nothing');
  const clicks = await Promise.all(Array.from({ length: 6 }, () => confirm(link)));
  assert.ok(clicks.every((r) => r.status === 200));
  const texts = await Promise.all(clicks.map((r) => r.text()));
  assert.equal(texts.filter((t) => t.includes('Done.')).length, 1, 'one click did it, the others read "already"');
  assert.equal((await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'report_schedule.external_confirm' AND target = $1`, [made.id])).rows[0].n, 1);
  assert.equal((await externalRow(made.id, email)).state, 'confirmed');
  assert.ok((await anon().req('GET', link)).text.includes('already confirmed'));
  // Forged and edited links.
  const token = decodeURIComponent(link.split('token=')[1]);
  const [v, org, rec, secret] = token.split('.');
  const otherOrg = B.orgId.replaceAll('-', '');
  for (const bad of [`${v}.${org}.${rec}.${secret[0] === 'A' ? 'B' : 'A'}${secret.slice(1)}`, `${v}.${otherOrg}.${rec}.${secret}`, `${v}.${org}.${randomUUID().replaceAll('-', '')}.${secret}`, 'c1.x.y.z', 'garbage', '', `${token}.x`]) {
    assert.equal((await anon().req('GET', `/api/v1/report-confirm?token=${encodeURIComponent(bad)}`)).status, 404, bad);
    assert.equal((await confirm(`/api/v1/report-confirm?token=${encodeURIComponent(bad)}`)).status, 404, bad);
  }
  // An unsubscribe token is not a confirmation token, nor the other way round.
  assert.equal((await confirm(`/api/v1/report-confirm?token=${signExternalUnsubscribe({ orgId: A.orgId, scheduleId: made.id, recipientId: made.externalRecipients[0].id })}`)).status, 404);
  assert.equal((await anon().req('POST', `/api/v1/report-unsubscribe?token=${encodeURIComponent(token)}`)).status, 404);
});

test('an expired link changes nothing; sending again gives a new link and the old one stops working; the delay between two mails holds', async () => {
  const did = await dashboard();
  const email = ext();
  const made = (await create(did, { externalRecipients: [email] })).json;
  const rid = made.externalRecipients[0].id;
  const old = confirmLink(email);
  const early = await A.client.req('POST', `${base(did)}/${made.id}/external-recipients/${rid}/resend`);
  assert.equal(early.status, 429, 'too soon after the first mail');
  assert.ok(Number(early.headers.get('retry-after')) > 3000);
  await q(`UPDATE report_external_recipients SET token_expires_at = now() - interval '1 second' WHERE id = $1`, [rid]);
  assert.equal((await anon().req('GET', old)).status, 410);
  assert.equal((await confirm(old)).status, 410);
  assert.equal((await externalRow(made.id, email)).state, 'pending');
  assert.equal((await A.client.req('GET', base(did))).json[0].externalRecipients[0].state, 'expired');
  await q(`UPDATE report_external_recipients SET invited_at = now() - interval '2 hours' WHERE id = $1`, [rid]);
  const again = await A.client.req('POST', `${base(did)}/${made.id}/external-recipients/${rid}/resend`);
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.externalRecipients[0].state, 'pending');
  const fresh = confirmLink(email);
  assert.notEqual(fresh, old);
  assert.equal((await confirm(old)).status, 404, 'the replaced link is dead');
  assert.equal((await confirm(fresh)).status, 200);
  assert.equal((await A.client.req('POST', `${base(did)}/${made.id}/external-recipients/${rid}/resend`)).json.reason, 'already_confirmed');
});

test('the report of an outside recipient leaves out every widget with personal data (titles too) and the dashboard link', async () => {
  const cohort = await A.client.req('POST', `/api/v1/projects/${projectId}/cohorts`, { name: `vip-${randomUUID().slice(0, 6)}`, kind: 'static', distinctIds: ['otter-user-1'] });
  const series = [{ id: 'A', event: 'signup', math: 'total' }];
  const { id, email } = await confirmedSchedule([
    TRENDS,
    { title: 'By plan', type: 'trends', params: { interval: 'day', series, breakdown: { property: 'plan' }, filters: { lastDays: 30 } } },
    { title: 'Otter plan only', type: 'trends', params: { interval: 'day', series, filters: { lastDays: 30, properties: [{ key: 'plan', op: 'eq', value: SECRET }] } } },
    { title: 'VIP cohort', type: 'trends', params: { interval: 'day', series, filters: { lastDays: 30, cohortIds: [cohort.json.id] } } },
    { title: 'Journeys', type: 'paths', params: { filters: { lastDays: 30 } } },
    { title: 'Traffic', type: 'web', params: { interval: 'day', filters: { lastDays: 30 } } },
  ]);
  // The owner gets the same slot with everything: the restriction is the recipient's, not the schedule's.
  await A.client.req('PATCH', `${base((await schedule(id)).dashboard_id)}/${id}`, { recipients: [A.userId] });
  await makeDue(id);
  const before = mails.length;
  assert.equal(await svc.tick(), 1);
  const owner = mailsTo(A.email, before)[0], outside = mailsTo(email, before)[0];
  assert.ok(owner.text.includes(SECRET), 'the member sees the breakdown');
  assert.ok(owner.text.includes('Journeys') && owner.text.includes('/account/'), 'the member gets the paths and the top pages');
  for (const hidden of ['By plan', 'Otter plan only', 'VIP cohort', 'Journeys', '/account/', 'Top pages', SECRET, 'Not available for your role', 'Open the dashboard', '/dashboards/']) {
    assert.ok(!outside.text.includes(hidden) && !outside.html!.includes(hidden), `outside mail contains ${hidden}`);
  }
  assert.match(outside.text, /All signups\n {2}signup ?: \d+/);
  assert.match(outside.text, /Traffic\n {2}Pageviews ?: \d+[^]*Visitors ?: \d+/, 'web analytics keeps its figures');
  assert.ok(outside.text.includes('Widgets that show or may show personal data are not included'));
  assert.ok(outside.text.includes('you agreed to get it from'));
  assert.match(outside.headers!['List-Unsubscribe'], /report-unsubscribe\?token=/);
  assert.equal((await schedule(id)).last_error, null);
});

test('when every widget shows personal data, an outside recipient gets nothing and the schedule says why', async () => {
  const { id, email } = await confirmedSchedule([{ title: 'By plan', type: 'trends', params: { interval: 'day', series: [{ id: 'A', event: 'signup', math: 'total' }], breakdown: { property: 'plan' }, filters: { lastDays: 30 } } }]);
  await makeDue(id);
  const before = mails.length;
  await svc.tick();
  assert.equal(mailsTo(email, before).length, 0);
  assert.equal((await schedule(id)).last_error, 'external_empty');
});

test('unsubscribe: the one-click link works for them, the old confirmation link cannot bring them back, only a new confirmation does', async () => {
  const { did, id, email } = await confirmedSchedule();
  const row = await externalRow(id, email);
  const oldConfirm = confirmLink(email);
  const url = `/api/v1/report-unsubscribe?token=${signExternalUnsubscribe({ orgId: A.orgId, scheduleId: id, recipientId: row.id })}`;
  assert.equal((await anon().req('GET', url)).status, 200);
  assert.equal((await externalRow(id, email)).state, 'confirmed', 'GET changed nothing');
  const post = await fetch(h.base + url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': ip() }, body: 'List-Unsubscribe=One-Click' });
  assert.equal(post.status, 200);
  assert.equal((await externalRow(id, email)).state, 'unsubscribed');
  assert.equal((await anon().req('POST', url)).status, 200, 'twice is fine');
  assert.equal((await q(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'report_schedule.external_unsubscribe' AND target = $1`, [id])).rows[0].n, 1);
  assert.equal((await A.client.req('GET', base(did))).json[0].externalRecipients[0].state, 'unsubscribed');
  await makeDue(id);
  let before = mails.length;
  await svc.tick();
  assert.equal(mailsTo(email, before).length, 0);
  assert.equal((await confirm(oldConfirm)).status, 404, 'the used confirmation link does not subscribe them again');
  // A member's token for the same ids is not theirs.
  assert.equal((await anon().req('POST', `/api/v1/report-unsubscribe?token=${signUnsubscribe({ orgId: A.orgId, scheduleId: id, userId: row.id })}`)).status, 404);
  await q(`UPDATE report_external_recipients SET invited_at = now() - interval '2 hours' WHERE id = $1`, [row.id]);
  assert.equal((await A.client.req('POST', `${base(did)}/${id}/external-recipients/${row.id}/resend`)).status, 200);
  assert.equal((await externalRow(id, email)).state, 'pending');
  assert.equal((await confirm(confirmLink(email))).status, 200);
  await makeDue(id);
  before = mails.length;
  await svc.tick();
  assert.equal(mailsTo(email, before).length, 1, 'back after confirming again');
});

test('caps: per address per week and per organization per day, whatever is removed and added again in between', async () => {
  const email = ext();
  const did = await dashboard();
  const s1 = (await create(did, { externalRecipients: [email] })).json;
  // Removed and added back, twice: each addition is a mail, and the third one in the week is the last.
  for (let i = 1; i < INVITES_PER_ADDRESS_PER_WEEK; i++) {
    assert.equal((await A.client.req('PATCH', `${base(did)}/${s1.id}`, { externalRecipients: [] , recipients: [A.userId] })).status, 200);
    assert.equal((await A.client.req('PATCH', `${base(did)}/${s1.id}`, { externalRecipients: [email] })).status, 200);
  }
  const over = await create(await dashboard(), { externalRecipients: [email] });
  assert.equal(over.status, 400, over.text);
  assert.equal(over.json.reason, 'invite_limit');
  assert.equal(mailsTo(email).length, INVITES_PER_ADDRESS_PER_WEEK);
  const removed = (await q(`SELECT metadata FROM audit_log WHERE action = 'report_schedule.external_remove' AND target = $1`, [s1.id])).rows;
  assert.equal(removed.length, INVITES_PER_ADDRESS_PER_WEEK - 1);
  // The organization's daily allowance, all addresses together.
  const used = (await q(`SELECT count(*)::int AS n FROM report_external_invites WHERE organization_id = $1 AND sent_at > now() - interval '1 day'`, [A.orgId])).rows[0].n;
  await q(`INSERT INTO report_external_invites (organization_id, email) SELECT $1, 'filler' || g || '@x.example' FROM generate_series(1, $2::int) g`, [A.orgId, INVITES_PER_ORG_PER_DAY - used - 1]);
  assert.equal((await create(await dashboard(), { externalRecipients: [ext()] })).status, 201, 'the last one of the day');
  const full = await create(await dashboard(), { externalRecipients: [ext()] });
  assert.equal(full.status, 429, full.text);
  assert.ok(Number(full.headers.get('retry-after')) > 0);
  await q(`DELETE FROM report_external_invites WHERE organization_id = $1`, [A.orgId]);
});

test('deleting the schedule or the dashboard removes outside recipients and their deliveries; the organization cascades too; row security holds', async () => {
  const a = await confirmedSchedule();
  await makeDue(a.id);
  await svc.tick();
  assert.equal((await q('SELECT count(*)::int AS n FROM report_external_deliveries WHERE schedule_id = $1', [a.id])).rows[0].n, 1);
  assert.equal((await A.client.req('DELETE', `${base(a.did)}/${a.id}`)).status, 204);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_external_recipients WHERE schedule_id = $1', [a.id])).rows[0].n, 0);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_external_deliveries WHERE schedule_id = $1', [a.id])).rows[0].n, 0);
  const b = await confirmedSchedule();
  assert.equal((await A.client.req('DELETE', `/api/v1/projects/${projectId}/dashboards/${b.did}`)).status, 204);
  assert.equal((await q('SELECT count(*)::int AS n FROM report_external_recipients WHERE schedule_id = $1', [b.id])).rows[0].n, 0);
  const fks = (await q(`SELECT conrelid::regclass::text AS t, confrelid::regclass::text AS r, confdeltype FROM pg_constraint
    WHERE contype = 'f' AND conrelid::regclass::text IN ('report_external_recipients', 'report_external_invites', 'report_external_deliveries') AND confrelid::regclass::text IN ('organizations', 'report_schedules')`)).rows;
  assert.ok(fks.length >= 4 && fks.every((f) => f.confdeltype === 'c'), JSON.stringify(fks));
  // The app role sees the rows of the organization it works for, and nothing without one.
  const c = await confirmedSchedule();
  const app = await h.app.get((await import('@sheeptrack/server/core/prisma.service.js')).PrismaService, { strict: false });
  for (const table of ['report_external_recipients', 'report_external_invites', 'report_external_deliveries']) {
    const none = await app.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`);
    assert.equal(none[0].n, 0, `${table} without an organization`);
    const other = await app.withOrg(B.orgId, (tx) => tx.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM ${table}`));
    assert.equal(other[0].n, 0, `${table} for another organization`);
  }
  assert.ok((await app.withOrg(A.orgId, (tx) => tx.$queryRawUnsafe<{ n: number }[]>('SELECT count(*)::int AS n FROM report_external_recipients WHERE schedule_id = $1::uuid', c.id)))[0].n === 1);
});

test('access does not outlive the right to grant it: an administrator who becomes a member or leaves takes their outside recipients with them', async () => {
  const admin = await invite('member');
  const promote = (role: string) => A.client.req('PATCH', `/api/v1/organizations/${A.orgId}/members/${admin.userId}`, { role });
  assert.equal((await promote('admin')).status, 200);
  const did = await dashboard();
  const theirs = ext(), owners = ext();
  const made = await create(did, { externalRecipients: [theirs] }, admin.client);
  assert.equal(made.status, 201, made.text);
  assert.equal((await A.client.req('PATCH', `${base(did)}/${made.json.id}`, { externalRecipients: [theirs, owners] })).status, 200);
  assert.equal((await confirm(confirmLink(theirs))).status, 200);
  // A raise or the same role revokes nothing.
  assert.equal((await promote('admin')).status, 200);
  assert.ok(await externalRow(made.json.id, theirs));
  assert.equal((await promote('member')).status, 200);
  assert.equal(await externalRow(made.json.id, theirs), undefined, 'the address they added is gone');
  assert.ok(await externalRow(made.json.id, owners), 'the one the owner added stays');
  const audit = (await q(`SELECT metadata FROM audit_log WHERE organization_id = $1 AND action = 'member.role' AND target = $2 ORDER BY ts DESC LIMIT 1`, [A.orgId, admin.userId])).rows[0];
  assert.equal(audit?.metadata?.revoked?.reportRecipients, 1, JSON.stringify(audit));
  // Leaving the organization does the same.
  assert.equal((await promote('admin')).status, 200);
  const again = ext();
  assert.equal((await admin.client.req('PATCH', `${base(did)}/${made.json.id}`, { externalRecipients: [owners, again] })).status, 200);
  assert.ok(await externalRow(made.json.id, again));
  assert.equal((await A.client.req('DELETE', `/api/v1/organizations/${A.orgId}/members/${admin.userId}`)).status, 204);
  assert.equal(await externalRow(made.json.id, again), undefined);
  assert.ok(await externalRow(made.json.id, owners));
  // An administrator whose custom role takes edit_dashboards away loses them too, like the route would refuse them.
  const restricted = await invite('member');
  assert.equal((await A.client.req('PATCH', `/api/v1/organizations/${A.orgId}/members/${restricted.userId}`, { role: 'admin' })).status, 200);
  const third = ext();
  assert.equal((await restricted.client.req('PATCH', `${base(did)}/${made.json.id}`, { externalRecipients: [owners, third] })).status, 200);
  const role = await A.client.req('POST', `/api/v1/organizations/${A.orgId}/custom-roles`, { name: `no-edit-${randomUUID().slice(0, 6)}`, baseRole: 'admin', removed: ['edit_dashboards'] });
  assert.equal(role.status, 201, role.text);
  assert.equal((await A.client.req('PUT', `/api/v1/organizations/${A.orgId}/members/${restricted.userId}/custom-role`, { customRoleId: role.json.id })).status, 200);
  assert.equal(await externalRow(made.json.id, third), undefined);
  assert.ok(await externalRow(made.json.id, owners));
});

test('names in the confirmation mail cannot become links: the organization writes them, the person has agreed to nothing', async () => {
  const made = await A.client.req('POST', `/api/v1/projects/${projectId}/dashboards`, { name: 'Log in at https://evil.example/login now', widgets: [TRENDS] });
  assert.equal(made.status, 201, made.text);
  const did = made.json.id as string;
  const email = ext();
  assert.equal((await create(did, { externalRecipients: [email] })).status, 201);
  const m = mailsTo(email).at(-1)!;
  const intro = m.text.split('\n')[0];
  assert.ok(intro.includes('evil\u2024example/login') && !intro.includes('://') && !intro.includes('evil.example'), intro);
  assert.equal(m.text.match(/https?:\/\//g)?.length, 1, 'the confirmation link is the only link');
});
