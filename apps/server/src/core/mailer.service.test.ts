import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

/** An https PUBLIC_URL refuses the default secrets of .env.example. */
const SECRETS = { JWT_SECRET: randomBytes(32).toString('hex'), ENCRYPTION_KEY: randomBytes(32).toString('hex') };

/** The configuration is read once at import: each case runs in its own process. Returns what the server would have printed. */
function sendWith(env: Record<string, string>): string {
  const script = `const { MailerService } = await import(${JSON.stringify(new URL('./mailer.service.js', import.meta.url).href)});
    const m = new MailerService(); console.log('configured=' + m.configured); if (!m.configured) await m.send('alice@example.com', 'Reset', 'link: secret-link-token');`;
  return execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, ...SECRETS, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

test('without SMTP on an https instance, the link is never printed', () => {
  const out = sendWith({ SMTP_URL: '', PUBLIC_URL: 'https://app.example.com' });
  assert.match(out, /configured=false/);
  assert.match(out, /no SMTP_URL.*Reset/);
  assert.ok(!out.includes('secret-link-token') && !out.includes('alice@example.com'), out);
});

test('without SMTP on a plain-http instance (development), the link is printed whole', () => {
  const out = sendWith({ SMTP_URL: '', PUBLIC_URL: 'http://localhost:3000' });
  assert.match(out, /secret-link-token/);
  assert.ok(!out.includes('alice@example.com'));
});

test('with SMTP the transport is configured', () => {
  assert.match(sendWith({ SMTP_URL: 'smtp://127.0.0.1:9', PUBLIC_URL: 'https://app.example.com' }), /configured=true/);
});
