// Quota e-mails at 80 % and 100 % (once per month, quota, threshold and quota value), the user's e-mail language, and the banner data.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

let h: Harness;
const run = randomUUID().slice(0, 8);
const mails: { to: string; subject: string; text: string }[] = [];
let failing = false;
let svc: import('../billing/quota-alerts.service.js').QuotaAlertsService;
const NOW = new Date('2026-12-17T12:00:00Z'), PERIOD = '2026-12';

before(async () => {
  h = await start();
  const { MailerService } = await import('../core/mailer.service.js');
  const mailer = h.app.get(MailerService, { strict: false });
  mailer.send = async (to: string, subject: string, text: string) => {
    if (failing) throw new Error('smtp down');
    mails.push({ to, subject, text });
  };
  const { QuotaAlertsService } = await import('../billing/quota-alerts.service.js');
  svc = h.app.get(QuotaAlertsService);
});
after(async () => { await h?.close(); });
beforeEach(() => { mails.length = 0; failing = false; });

/** An organization on a plan with small quotas, an admin who reads French, a member and a viewer (who get nothing). */
async function org(limits: object = { events_per_month: 1000, replay_sessions_per_month: 10, replay_bytes_per_month: 1_000_000 }) {
  const o = await signup(h.base, `qa-${run}`);
  const plan = (await h.owner.query('INSERT INTO plans (name, limits) VALUES ($1, $2) RETURNING id', [`qa-${randomUUID()}`, JSON.stringify(limits)])).rows[0].id;
  await h.owner.query('UPDATE organizations SET plan_id = $2 WHERE id = $1', [o.orgId, plan]);
  const emails: Record<string, string> = { owner: o.email };
  for (const [role, locale] of [['admin', 'fr'], ['member', 'fr'], ['viewer', 'en']] as const) {
    const email = `qa-${role}-${randomUUID()}@e2e.test`;
    const u = (await h.owner.query(`INSERT INTO users (email, email_verified_at, locale) VALUES ($1, now(), $2) RETURNING id`, [email, locale])).rows[0].id;
    await h.owner.query('INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3)', [u, o.orgId, role]);
    emails[role] = email;
  }
  return { ...o, emails, plan };
}
type Org = Awaited<ReturnType<typeof org>>;
async function setUsage(o: Org, metric: string, value: number, period = PERIOD) {
  await h.owner.query(`INSERT INTO org_usage (organization_id, period, metric, value) VALUES ($1, $2, $3, $4)
    ON CONFLICT (organization_id, period, metric) DO UPDATE SET value = EXCLUDED.value`, [o.orgId, period, metric, value]);
}
const mine = (o: Org) => mails.filter((m) => Object.values(o.emails).includes(m.to));
const sentRows = async (o: Org) => (await h.owner.query('SELECT metric, threshold, quota::int AS quota, sent_at IS NOT NULL AS sent FROM quota_alerts WHERE organization_id = $1 ORDER BY metric, threshold', [o.orgId])).rows;

test('80 %: just under sends nothing; at 80 % owners and admins get one mail each, in their language; never twice', async () => {
  const o = await org();
  await setUsage(o, 'events', 799);
  await svc.run(NOW);
  assert.equal(mine(o).length, 0, '79.9 %: nothing');
  await setUsage(o, 'events', 800);
  await svc.run(NOW);
  const got = mine(o);
  assert.deepEqual(got.map((m) => m.to).sort(), [o.emails.owner, o.emails.admin].sort(), 'owner and admin only');
  const owner = got.find((m) => m.to === o.emails.owner)!, admin = got.find((m) => m.to === o.emails.admin)!;
  assert.match(owner.subject, /80% of the events quota used/, 'no locale set: English');
  assert.match(owner.text, /800 of 1,000 \(month 2026-12\)/);
  assert.match(owner.text, /\/organization\?tab=plan/);
  assert.match(admin.subject, /80 % du quota d'événements utilisé$/);
  mails.length = 0;
  await setUsage(o, 'events', 900);
  await svc.run(NOW);
  assert.equal(mine(o).length, 0, 'once per month and threshold');
  assert.deepEqual(await sentRows(o), [{ metric: 'events', threshold: 80, quota: 1000, sent: true }]);
});

test('100 %: exactly at the quota sends the 100 % mail once; a jump past both thresholds sends one mail (100 %) and claims both', async () => {
  const o = await org();
  await setUsage(o, 'events', 850);
  await svc.run(NOW);
  assert.equal(mine(o).length, 2);
  mails.length = 0;
  await setUsage(o, 'events', 1000);
  await setUsage(o, 'replay_sessions', 12); // from 0 to 120 % between two runs
  await svc.run(NOW);
  const name = (await h.owner.query('SELECT name FROM organizations WHERE id = $1', [o.orgId])).rows[0].name;
  const subjects = mine(o).filter((m) => m.to === o.emails.owner).map((m) => m.subject).sort();
  assert.deepEqual(subjects, [`${name}: events quota reached`, `${name}: session replays quota reached`].sort());
  assert.match(mine(o).find((m) => m.to === o.emails.owner && /events/.test(m.subject))!.text, /New events are refused until January 1, 2027/);
  assert.deepEqual(await sentRows(o), [
    { metric: 'events', threshold: 80, quota: 1000, sent: true }, { metric: 'events', threshold: 100, quota: 1000, sent: true },
    { metric: 'replay_sessions', threshold: 80, quota: 10, sent: true }, { metric: 'replay_sessions', threshold: 100, quota: 10, sent: true },
  ]);
  mails.length = 0;
  await svc.run(NOW);
  assert.equal(mine(o).length, 0);
});

test('a new quota value (plan change) re-arms the alerts; the month after starts over', async () => {
  const o = await org();
  await setUsage(o, 'events', 1000);
  await svc.run(NOW);
  assert.equal(mine(o).length, 2);
  mails.length = 0;
  // Upgraded to a bigger plan: 1000 of 1200 is 83 %, a new 80 % alert for the new quota.
  await h.owner.query(`UPDATE plans SET limits = '{"events_per_month": 1200}' WHERE id = $1`, [o.plan]);
  await svc.run(NOW);
  assert.equal(mine(o).length, 2);
  assert.match(mine(o).find((m) => m.to === o.emails.owner)!.text, /of 1,200 /, "the new quota");
  assert.match(mine(o).find((m) => m.to === o.emails.admin)!.text, /sur 1\s200 /u, "French digit grouping (narrow no-break space)");
  mails.length = 0;
  // Next month: the counters of December are not read any more.
  await svc.run(new Date('2027-01-02T00:00:00Z'));
  assert.equal(mine(o).length, 0);
  await setUsage(o, 'events', 960, '2027-01');
  await svc.run(new Date('2027-01-02T00:00:00Z'));
  assert.equal(mine(o).length, 2, 'January has its own alerts');
});

test('e-mail failure: nothing is marked sent, no retry within 10 minutes, then the alert goes out', async () => {
  const o = await org();
  await setUsage(o, 'replay_bytes', 1_000_000);
  failing = true;
  await svc.run(NOW);
  assert.equal(mine(o).length, 0);
  assert.ok((await sentRows(o)).every((r: { sent: boolean }) => !r.sent), 'claimed, not sent');
  failing = false;
  await svc.run(NOW);
  assert.equal(mine(o).length, 0, 'the claim holds for 10 minutes (another instance may be sending)');
  await h.owner.query(`UPDATE quota_alerts SET claimed_at = now() - interval '11 minutes' WHERE organization_id = $1`, [o.orgId]);
  await svc.run(NOW);
  assert.equal(mine(o).filter((m) => m.to === o.emails.owner).length, 1);
  assert.ok((await sentRows(o)).every((r: { sent: boolean }) => r.sent));
});

test('two runs at once (two instances) send each alert once', async () => {
  const o = await org();
  await setUsage(o, 'events', 1500);
  await Promise.all([svc.run(NOW), svc.run(NOW), svc.run(NOW)]);
  assert.equal(mine(o).filter((m) => m.to === o.emails.owner).length, 1);
  assert.equal(mine(o).filter((m) => m.to === o.emails.admin).length, 1);
});

test('no quota (unlimited plan, no plan) and a quota of 0 send nothing; an organization being deleted gets nothing', async () => {
  const unlimited = await org({});
  await setUsage(unlimited, 'events', 10 ** 9);
  const zero = await org({ events_per_month: 0 });
  await setUsage(zero, 'events', 5);
  const deleting = await org();
  await setUsage(deleting, 'events', 5000);
  await h.owner.query('UPDATE organizations SET deletion_requested_at = now() WHERE id = $1', [deleting.orgId]);
  await svc.run(NOW);
  assert.equal(mine(unlimited).length + mine(zero).length + mine(deleting).length, 0);
});

test('billing status: the quotas at 80 % or more, for the banner (GET: any member); another organization cannot read them', async () => {
  const o = await org();
  const period = new Date().toISOString().slice(0, 7);
  await setUsage(o, 'events', 850, period);
  await setUsage(o, 'replay_sessions', 10, period);
  const st = await o.client.req('GET', `/api/v1/organizations/${o.orgId}/billing`);
  assert.equal(st.status, 200, st.text);
  assert.deepEqual(st.json.alerts, [{ metric: 'events', level: 80 }, { metric: 'replay_sessions', level: 100 }]);
  const other = await signup(h.base, `qa-other-${run}`);
  assert.equal((await other.client.req('GET', `/api/v1/organizations/${o.orgId}/billing`)).status, 404, 'another organization cannot read it');
});

test('locale: PUT /me/locale stores fr or en, refuses anything else; GET /me returns it', async () => {
  const o = await signup(h.base, `qa-locale-${run}`);
  assert.equal((await o.client.req('GET', '/api/v1/me')).json.user.locale, null);
  const ok = await o.client.req('PUT', '/api/v1/me/locale', { locale: 'fr' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await o.client.req('GET', '/api/v1/me')).json.user.locale, 'fr');
  for (const locale of ['de', '', 'FR', null]) assert.equal((await o.client.req('PUT', '/api/v1/me/locale', { locale })).status, 400, String(locale));
  assert.equal((await new Client(h.base).req('PUT', '/api/v1/me/locale', { locale: 'en' })).status, 401);
});
