// Data processing agreement of the hosted offer: who may accept, what is recorded, new versions, the first project of an organization,
// the proof that outlives the organization, and nothing at all on a self-hosted instance.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, signup, start, type Harness } from './harness.js';

const dir = await mkdtemp(join(tmpdir(), 'dpa-e2e-'));
const OPERATOR_EMAIL = `dpa-op-${randomUUID()}@e2e.test`;
process.env.LEGAL_DIR = dir;
process.env.OPERATOR_EMAILS = OPERATOR_EMAIL;
process.env.TENANCY_MODE = 'multi';
process.env.REQUIRE_EMAIL_VERIFICATION = 'false';

let h: Harness;
let operator: Client;
const mails: { to: string; subject: string; text: string }[] = [];
let mailFailure = false;
const drain = async () => (h.app.get((await import('../legal/legal.service.js')).LegalService, { strict: false })).drain();

const content = (lang: string, version: string) => `---\nversion: "${version}"\ndate: 2027-01-15\n---\n\n# ${lang} ${version}\n\nTexte accepté à ${version}.\n`;
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
async function publish(version: string) {
  const both = { fr: 'a', en: 'b' };
  await Promise.all([
    writeFile(join(dir, 'dpa.fr.md'), content('fr', version)), writeFile(join(dir, 'dpa.en.md'), content('en', version)),
    writeFile(join(dir, 'subprocessors.json'), JSON.stringify([{ name: 'Acme', purpose: both, location: both, transfer: both, optional: true }])),
  ]);
}
const set = (body: object) => operator.req('PATCH', '/api/v1/operator/legal', body);
const form = (version: string, over: object = {}) => ({
  language: 'fr', sha256: sha(content('fr', version)), previousId: null, legalName: ' Dupuy SARL ', address: '1 rue du Bac\n75007 Paris', registrationNumber: '', country: 'FR',
  signatoryName: 'Anne Dupuy', signatoryTitle: 'Gérante', authorized: true, ...over,
});
type Org = Awaited<ReturnType<typeof signup>>;
const accept = (o: Org, body: object, c = o.client) => c.req('POST', `/api/v1/organizations/${o.orgId}/dpa/acceptances`, body);
const view = async (o: Org) => (await o.client.req('GET', `/api/v1/organizations/${o.orgId}/dpa`)).json;
const status = async (o: Org) => (await o.client.req('GET', `/api/v1/organizations/${o.orgId}/dpa/status`)).json;
const rows = async (orgId: string) => (await h.owner.query('SELECT * FROM dpa_acceptances WHERE organization_id = $1 ORDER BY accepted_at', [orgId])).rows;

before(async () => {
  await publish('2027-draft');
  h = await start();
  const { MailerService } = await import('../core/mailer.service.js');
  h.app.get(MailerService, { strict: false }).send = async (to: string, subject: string, text: string) => { if (mailFailure) throw new Error('SMTP down'); mails.push({ to, subject, text }); };
  operator = new Client(h.base);
  assert.equal((await operator.req('POST', '/api/v1/auth/signup', { email: OPERATOR_EMAIL, password: 'correct horse battery', organizationName: `dpa-op-${randomUUID()}` })).status, 201);
  await h.owner.query('UPDATE users SET email_verified_at = now() WHERE email = $1', [OPERATOR_EMAIL]);
  await h.owner.query('UPDATE legal_settings SET dpa_enabled = false, dpa_deadline = NULL');
});
after(async () => {
  await h?.owner.query('UPDATE legal_settings SET dpa_enabled = false, dpa_deadline = NULL').catch(() => undefined);
  await h?.close();
  await rm(dir, { recursive: true, force: true });
});

test('off by default: nothing public, nothing in the organization, projects are created as before; only the operator switches it on', async () => {
  await publish('2027-01');
  const o = await signup(h.base, 'dpa-off');
  for (const path of ['dpa', 'dpa?lang=en', 'subprocessors']) assert.equal((await new Client(h.base).req('GET', `/api/v1/legal/${path}`)).status, 404, path);
  assert.deepEqual(await view(o), { available: false });
  assert.deepEqual([(await status(o)).available, (await status(o)).state], [false, 'none']);
  assert.equal((await accept(o, form('2027-01'))).status, 404);
  assert.equal((await o.client.req('POST', '/api/v1/projects', { name: 'free' })).status, 201);
  assert.equal((await o.client.req('GET', '/api/v1/operator/legal')).status, 403);
  assert.equal((await o.client.req('PATCH', '/api/v1/operator/legal', { dpaEnabled: true })).status, 403);
  for (const bad of [{ dpaEnabled: null }, { dpaEnabled: 'yes' }, { deadline: '2027-02-30' }, { deadline: 'soon' }]) assert.equal((await set(bad)).status, 400, JSON.stringify(bad));
  const on = await set({ dpaEnabled: true });
  assert.equal(on.status, 200, on.text);
  assert.deepEqual([on.json.dpaEnabled, on.json.deadline, on.json.problem, on.json.fr.version, on.json.subprocessors], [true, null, null, '2027-01', 1]);
  assert.ok((await h.owner.query(`SELECT 1 FROM operator_audit_log WHERE action = 'operator.legal.settings' AND metadata = '{"dpaEnabled": true}'`)).rowCount);
});

test('a draft is readable, marked as such, never accepted, and changes nothing for anyone', async () => {
  await publish('2027-draft');
  const pub = await new Client(h.base).req('GET', '/api/v1/legal/dpa?lang=en');
  assert.deepEqual([pub.status, pub.json.draft, pub.json.version, pub.json.sha256], [200, true, '2027-draft', sha(content('en', '2027-draft'))]);
  const o = await signup(h.base, 'dpa-draft');
  const r = await accept(o, form('2027-draft'));
  assert.deepEqual([r.status, r.json.error], [409, 'dpa_draft']);
  assert.deepEqual(await status(o), { available: true, state: 'none', version: null, deadline: null, firstProject: false });
  assert.equal((await o.client.req('POST', '/api/v1/projects', { name: 'x' })).status, 201);
  assert.equal((await rows(o.orgId)).length, 0);
  await rm(join(dir, 'dpa.en.md'));
  assert.equal((await new Client(h.base).req('GET', '/api/v1/legal/dpa?lang=en')).status, 404);
  assert.equal((await accept(o, form('2027-draft'))).json.error, 'dpa_unavailable');
  assert.equal((await new Client(h.base).req('GET', '/api/v1/legal/dpa?lang=de')).status, 400);
});

test('a new organization accepts before its first project; the record, the journal, the copy by e-mail and the exact text', async () => {
  await publish('2027-01');
  assert.equal((await set({ deadline: '2027-03-01' })).json.deadline, '2027-03-01');
  const o = await signup(h.base, 'dpa-new');
  assert.deepEqual(await status(o), { available: true, state: 'accept', version: '2027-01', deadline: '2027-03-01', firstProject: true });
  const blocked = await Promise.all([1, 2].map((i) => o.client.req('POST', '/api/v1/projects', { name: `p${i}` })));
  assert.deepEqual(blocked.map((r) => [r.status, r.json.error]), [[409, 'dpa_required'], [409, 'dpa_required']]);

  const bad: [string, object][] = [
    ['a blank name', { legalName: '   ' }], ['a name over 200', { legalName: 'x'.repeat(201) }], ['an address over 500', { address: 'x'.repeat(501) }], ['a country name', { country: 'France' }],
    ['no declaration', { authorized: false }], ['no signatory', { signatoryName: undefined }], ['no title', { signatoryTitle: '' }], ['no previousId', { previousId: undefined }], ['an unknown language', { language: 'de' }], ['a made-up hash', { sha256: 'abc' }],
  ];
  for (const [what, over] of bad) assert.equal((await accept(o, form('2027-01', over))).status, 400, what);
  assert.equal((await accept(o, form('2027-01', { language: 'en' }))).json.error, 'dpa_changed', 'the hash of another text');

  const double = await Promise.all([accept(o, form('2027-01', { legalName: 'x'.repeat(200) })), accept(o, form('2027-01', { legalName: 'x'.repeat(200) }))]);
  assert.deepEqual(double.map((r) => r.status).sort(), [201, 409], 'two clicks, one acceptance');
  const ok = double.find((r) => r.status === 201)!;
  const [row, ...more] = await rows(o.orgId);
  assert.equal(more.length, 0);
  assert.deepEqual([row.id, row.user_id, row.user_email, row.user_role, row.version, row.document_date, row.language, row.registration_number, row.country, row.signatory_title, row.organization_deleted_at],
    [ok.json.id, o.userId, o.email, 'owner', '2027-01', '2027-01-15', 'fr', null, 'FR', 'Gérante', null]);
  assert.equal(sha(row.text), row.text_sha256);
  const audit = (await h.owner.query(`SELECT target, metadata FROM audit_log WHERE organization_id = $1 AND action = 'dpa.accept'`, [o.orgId])).rows;
  assert.deepEqual([audit.length, audit[0].target, audit[0].metadata.sha256, audit[0].metadata.signatoryName], [1, row.id, row.text_sha256, 'Anne Dupuy']);
  await drain();
  const sent = mails.filter((m) => m.to === o.email);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.endsWith(content('fr', '2027-01')) && sent[0].text.includes(`/legal/signed/${o.orgId}/${row.id}`));

  assert.deepEqual([(await status(o)).state, (await status(o)).firstProject, (await status(o)).deadline], ['done', false, null]);
  assert.equal((await o.client.req('POST', '/api/v1/projects', { name: 'first' })).status, 201);
  const v = await view(o);
  assert.deepEqual([v.upToDate, v.acceptances.length, v.acceptances[0].text], [true, 1, undefined]);
  const file = await o.client.req('GET', `/api/v1/organizations/${o.orgId}/dpa/acceptances/${row.id}/text`);
  assert.equal(file.text, content('fr', '2027-01'));
  assert.equal(file.headers.get('content-disposition'), 'attachment; filename="dpa-2027-01-fr.md"');
});

test('an organization that already has a project is never blocked; a mail that cannot be sent does not undo the acceptance', async () => {
  await publish('2027-draft');
  const o = await signup(h.base, 'dpa-old');
  assert.equal((await o.client.req('POST', '/api/v1/projects', { name: 'before' })).status, 201);
  await publish('2027-01');
  assert.deepEqual([(await status(o)).state, (await status(o)).firstProject], ['accept', false]);
  assert.notEqual((await o.client.req('POST', '/api/v1/projects', { name: 'second' })).json?.error, 'dpa_required');
  mailFailure = true;
  try {
    assert.equal((await accept(o, form('2027-01'))).status, 201);
    await drain();
  } finally { mailFailure = false; }
  assert.equal((await status(o)).state, 'done');
});

test('a new version: the older acceptance still binds and its text can be downloaded, until an owner accepts the new one', async () => {
  await publish('2027-01');
  const o = await signup(h.base, 'dpa-renew');
  const first = (await accept(o, form('2027-01'))).json.id as string;
  await publish('2027-06');
  assert.deepEqual([(await status(o)).state, (await status(o)).version, (await status(o)).firstProject], ['renew', '2027-06', false]);
  let v = await view(o);
  assert.deepEqual([v.upToDate, v.documents.fr.version, v.acceptances[0].version], [false, '2027-06', '2027-01'], 'owners see both');
  const text = (id: string) => o.client.req('GET', `/api/v1/organizations/${o.orgId}/dpa/acceptances/${id}/text`);
  assert.equal((await text(first)).text, content('fr', '2027-01'));
  assert.equal((await accept(o, form('2027-01', { previousId: first }))).json.error, 'dpa_changed', 'a page opened before the new version');
  assert.equal((await accept(o, form('2027-06'))).json.error, 'dpa_already_accepted');
  const second = await accept(o, form('2027-06', { previousId: first, language: 'en', sha256: sha(content('en', '2027-06')) }));
  assert.equal(second.status, 201, second.text);
  v = await view(o);
  assert.deepEqual([v.upToDate, v.acceptances.map((a: { version: string }) => a.version)], [true, ['2027-06', '2027-01']]);
  assert.equal((await text(first)).text, content('fr', '2027-01'));
  // The operator withdraws the contract: the proof stays readable by the customer.
  await set({ dpaEnabled: false });
  try {
    assert.equal((await text(first)).status, 200);
    v = await view(o);
    assert.deepEqual([v.available, v.documents.fr, v.acceptances.length], [true, null, 2], 'and still listed');
    assert.equal((await status(o)).state, 'none');
  } finally { await set({ dpaEnabled: true }); }
});

test('who: an admin reads, only an owner accepts; members, API keys, support sessions and other organizations are refused', async () => {
  await publish('2027-01');
  const o = await signup(h.base, 'dpa-roles'), other = await signup(h.base, 'dpa-other');
  const id = (await accept(o, form('2027-01'))).json.id as string;
  const as = async (role: string) => {
    const u = await signup(h.base, `dpa-${role}`);
    await h.owner.query(`INSERT INTO memberships (user_id, organization_id, role) VALUES ($1, $2, $3::"Role")`, [u.userId, o.orgId, role]);
    assert.equal((await u.client.req('POST', '/api/v1/me/switch-org', { organizationId: o.orgId })).status < 300, true);
    return u.client;
  };
  const base = `/api/v1/organizations/${o.orgId}/dpa`, next = form('2027-01', { previousId: id });
  const admin = await as('admin'), member = await as('member');
  assert.deepEqual([(await admin.req('GET', base)).status, (await admin.req('GET', `${base}/acceptances/${id}`)).status, (await accept(o, next, admin)).status], [200, 200, 403]);
  assert.deepEqual([(await member.req('GET', base)).status, (await member.req('GET', `${base}/acceptances/${id}/text`)).status, (await member.req('GET', `${base}/status`)).status, (await accept(o, next, member)).status], [403, 403, 200, 403]);
  for (const path of [base, `${base}/status`, `${base}/acceptances/${id}`]) assert.ok([403, 404].includes((await other.client.req('GET', path)).status), path);
  assert.equal((await other.client.req('GET', `/api/v1/organizations/${other.orgId}/dpa/acceptances/${id}`)).status, 404, 'the acceptance of another organization');
  const project = (await o.client.req('POST', '/api/v1/projects', { name: 'k' })).json.id;
  const key = (await o.client.req('POST', `/api/v1/projects/${project}/api-keys`, { name: 'all', scopes: ['read', 'write'] })).json.secret;
  assert.ok([403, 404].includes((await accept(o, next, new Client(h.base, { authorization: `Bearer ${key}` }))).status));
  assert.equal((await o.client.req('POST', `/api/v1/organizations/${o.orgId}/support-access`, { hours: 1 })).status, 201);
  const support = new Client(h.base);
  support.cookies = new Map(operator.cookies);
  assert.equal((await support.req('POST', '/api/v1/operator/support/impersonate', { organizationId: o.orgId, userId: o.userId })).status, 200);
  assert.equal((await accept(o, next, support)).status, 403);
  assert.equal((await rows(o.orgId)).length, 1);
});

test('the export holds the acceptance; the proof outlives the organization, unreadable to the others, and goes 5 years later', async () => {
  await publish('2027-01');
  const o = await signup(h.base, 'dpa-gone'), stays = await signup(h.base, 'dpa-stays');
  await accept(o, form('2027-01'));
  const [mine] = await rows(o.orgId);
  await accept(stays, form('2027-01'));
  const x = await o.client.req('POST', `/api/v1/organizations/${o.orgId}/export`);
  assert.equal(x.json.tables.dpa_acceptances, 1, x.text);

  const { PurgeService } = await import('../retention/purge.service.js');
  const { RetentionService } = await import('../retention/retention.service.js');
  const { PrismaService } = await import('../core/prisma.service.js');
  const purge = () => h.app.get(RetentionService).purgeContractAcceptances();
  await h.app.get(PurgeService).deleteOrganization(o.orgId);
  await h.owner.query('DELETE FROM users WHERE id = $1', [o.userId]);
  const [kept] = await rows(o.orgId);
  assert.deepEqual([kept.organization_name, kept.user_email, kept.signatory_name, kept.text_sha256], [mine.organization_name, o.email, 'Anne Dupuy', sha(content('fr', '2027-01'))]);
  assert.ok(Date.now() - kept.organization_deleted_at.getTime() < 60_000);
  assert.equal((await rows(stays.orgId))[0].organization_deleted_at, null);

  const prisma = h.app.get(PrismaService);
  assert.equal(await prisma.dpaAcceptance.count(), 0, 'invisible without the organization');
  await assert.rejects(prisma.withOrg(stays.orgId, (tx) => tx.$executeRaw`UPDATE dpa_acceptances SET legal_name = 'x'`), 'a proof is never edited');
  await assert.rejects(prisma.withOrg(stays.orgId, (tx) => tx.$executeRaw`DELETE FROM dpa_acceptances`));

  await h.owner.query(`UPDATE dpa_acceptances SET organization_deleted_at = now() - interval '5 years' + interval '1 hour' WHERE organization_id = $1`, [o.orgId]);
  await purge();
  assert.equal((await rows(o.orgId)).length, 1, 'one hour before the end');
  await h.owner.query(`UPDATE dpa_acceptances SET organization_deleted_at = now() - interval '5 years' - interval '1 hour' WHERE organization_id = $1`, [o.orgId]);
  await purge();
  assert.equal((await rows(o.orgId)).length, 0);
  assert.equal((await rows(stays.orgId)).length, 1, 'a living organization keeps its proof');
});

test('self-hosted (one organization): hidden and without effect, even with the switch left on', async () => {
  await publish('2027-01');
  const o = await signup(h.base, 'dpa-single');
  const { config } = await import('../config.js');
  (config as { tenancyMode: string }).tenancyMode = 'single';
  try {
    assert.equal((await new Client(h.base).req('GET', '/api/v1/legal/dpa')).status, 404);
    assert.deepEqual(await view(o), { available: false });
    assert.equal((await status(o)).available, false);
    assert.equal((await accept(o, form('2027-01'))).status, 404);
    assert.equal((await o.client.req('POST', '/api/v1/projects', { name: 'x' })).status, 201);
    assert.equal((await set({ dpaEnabled: true })).status, 409);
    assert.deepEqual([(await operator.req('GET', '/api/v1/operator/legal')).json.multiTenant, (await operator.req('GET', '/api/v1/operator/legal')).json.dpaEnabled], [false, false]);
  } finally { (config as { tenancyMode: string }).tenancyMode = 'multi'; }
});
