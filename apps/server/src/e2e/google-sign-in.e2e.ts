// Google as the instance provider, for an address Google does not host (no `hd` claim): no account, no identity, no mail.
// Only the exchange with Google is replaced; accounts, mails, invitations and sessions are real.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Client, signup, start, type Harness } from './harness.js';

const OPERATOR_EMAIL = `operator-${randomUUID()}@corp.example`;
Object.assign(process.env, { OIDC_ISSUER: 'https://accounts.google.com', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's', OPERATOR_EMAILS: OPERATOR_EMAIL, SIGNUP_RATE_PER_HOUR: '100' });
const PASSWORD = 'correct horse battery';
let h: Harness;
let drain: () => Promise<void>;
const mails: { to: string; text: string }[] = [];
const q = (sql: string, params: unknown[] = []) => h.owner.query(sql, params);

before(async () => {
  h = await start();
  const { MailerService } = await import('../core/mailer.service.js');
  const { AuthService } = await import('../auth/auth.service.js');
  const { OidcService } = await import('../auth/oidc.service.js');
  const mailer = h.app.get(MailerService, { strict: false });
  mailer.send = async (to: string, _s: string, text: string) => void mails.push({ to, text });
  Object.defineProperty(mailer, 'configured', { value: true });
  drain = () => h.app.get(AuthService, { strict: false }).drain();
  const oidc = h.app.get(OidcService, { strict: false });
  oidc.start = async () => ({ url: 'https://accounts.google.com/o', checks: { verifier: 'v', state: 's', nonce: 'n' } });
  oidc.finish = async (url: URL) => {
    const email = url.searchParams.get('as')!, sub = url.searchParams.get('sub') ?? email, hd = url.searchParams.get('hd');
    return { issuer: 'https://accounts.google.com', subject: `g-${sub}`, email, emailVerified: true, ...(hd ? { hostedDomain: hd } : {}) };
  };
});
after(() => h?.close());

async function google(c: Client, email: string, extra: Record<string, string> = {}) {
  await c.req('GET', '/api/v1/auth/oidc/login');
  const r = await c.req('GET', `/api/v1/auth/oidc/callback?${new URLSearchParams({ as: email, ...extra })}`);
  assert.equal(r.status, 302, r.text);
  await drain();
  return r.headers.get('location')!;
}
const signedIn = async (c: Client) => (await c.req('GET', '/api/v1/me')).status === 200;
const linkOf = (email: string, re: RegExp) => re.exec([...mails].reverse().find((m) => m.to === email && re.test(m.text))?.text ?? '')?.[1] ?? '';
const row = async (email: string) => (await q('SELECT email_verified_at, oidc_subject FROM users WHERE email=$1', [email])).rows[0];
const REFUSED = '/login?sso=email_not_hosted&provider=google';

test('an address Google does not host: no user, no identity, no mail, no operator right', async () => {
  const other = `x-${randomUUID()}@corp.example`;
  for (const [email, extra] of [[OPERATOR_EMAIL, {}], [other, { hd: 'other.example' }]] as const) {
    const c = new Client(h.base), users = (await q('SELECT count(*)::int AS n FROM users')).rows[0].n, sent = mails.length;
    assert.equal(await google(c, email, extra), REFUSED);
    assert.equal(await signedIn(c), false);
    assert.equal(await row(email), undefined);
    assert.equal((await q('SELECT count(*)::int AS n FROM users')).rows[0].n, users);
    assert.equal((await q('SELECT count(*)::int AS n FROM users WHERE oidc_subject=$1', [`g-${email}`])).rows[0].n, 0);
    assert.equal(mails.length, sent);
  }
});

test('an address Google hosts gets in at once', async () => {
  const c = new Client(h.base);
  assert.equal(await google(c, `w-${randomUUID()}@corp.example`, { hd: 'corp.example' }), '/');
  assert.equal(await signedIn(c), true);
});

test('an invitation does not open the way: refused before and after it, and accepting links no identity', async () => {
  const owner = await signup(h.base, 'ginv'), email = `i-${randomUUID()}@corp.example`, stranger = new Client(h.base), guest = new Client(h.base);
  const inv = await owner.client.req('POST', `/api/v1/organizations/${owner.orgId}/invitations`, { email, role: 'member' });
  assert.equal(inv.status, 201, inv.text);
  assert.equal(await google(stranger, email), REFUSED);
  const token = linkOf(email, /\/invitation\/([\w-]+)/);
  assert.ok((await guest.req('POST', '/api/v1/invitations/accept', { token, password: PASSWORD })).status < 300);
  assert.equal((await row(email)).oidc_subject, null);
  assert.equal(await google(stranger, email), '/login?sso=account_exists&provider=google');
  assert.equal(await signedIn(stranger), false);
});

test('an identity linked while the address was unproven is dropped by the e-mail link and by a password reset', async () => {
  for (const way of ['verify', 'reset'] as const) {
    const email = `o-${randomUUID()}@corp.example`, stranger = new Client(h.base), owner = new Client(h.base), sub = `stranger-${email}`;
    assert.equal((await stranger.req('POST', '/api/v1/auth/signup', { email, password: 'the stranger password' })).status, 201); // the harness does not require verification
    assert.equal((await stranger.req('POST', '/api/v1/me/oidc/link')).status, 200);
    const back = await stranger.req('GET', `/api/v1/auth/oidc/callback?${new URLSearchParams({ as: email, sub })}`);
    assert.equal(back.headers.get('location'), '/account?sso=linked&provider=google');
    if (way === 'verify') {
      await owner.req('POST', '/api/v1/auth/resend-verification', { email });
      await drain();
      assert.equal((await owner.req('POST', '/api/v1/auth/verify-email', { token: linkOf(email, /verify-email\?token=([\w-]+)/) })).status, 200);
    } else {
      await owner.req('POST', '/api/v1/auth/forgot-password', { email });
      await drain();
      assert.equal((await owner.req('POST', '/api/v1/auth/reset-password', { token: linkOf(email, /reset-password\?token=([\w-]+)/), password: PASSWORD })).status, 204);
    }
    assert.equal((await row(email)).oidc_subject, null, way);
    assert.equal(await google(new Client(h.base), email, { sub }), '/login?sso=account_exists&provider=google', way);
  }
});
