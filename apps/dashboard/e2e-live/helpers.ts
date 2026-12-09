import { createHmac, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { LIVE } from './env';

export const PASSWORD = 'correct horse battery';

/** A fresh address per call: runs share one database and one inbox. */
export const uniqueEmail = (label: string): string => `${label}-${Date.now().toString(36)}${randomBytes(3).toString('hex')}@live.test`;

export interface Mail { id: string; subject: string; text: string; to: string[] }

async function fetchMails(to: string, subject?: RegExp): Promise<Mail[]> {
  const res = await fetch(`${LIVE.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  if (!res.ok) throw new Error(`Mailpit answered ${res.status}`);
  const list = (await res.json()) as { messages: { ID: string; Subject: string; Created: string }[] };
  const hits = list.messages.filter((m) => !subject || subject.test(m.Subject)).sort((a, b) => Date.parse(a.Created) - Date.parse(b.Created));
  return Promise.all(hits.map(async (m) => {
    const full = (await (await fetch(`${LIVE.mailpitUrl}/api/v1/message/${m.ID}`)).json()) as { Text: string; To: { Address: string }[] };
    return { id: m.ID, subject: m.Subject, text: full.Text, to: full.To.map((a) => a.Address) };
  }));
}

/** Waits until at least `count` messages to `to` (matching `subject`) are in Mailpit; returns them, oldest first. */
export async function waitForMails(to: string, count: number, subject?: RegExp, timeoutMs = 15_000): Promise<Mail[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mails = await fetchMails(to, subject);
    if (mails.length >= count) return mails;
    if (Date.now() > deadline) throw new Error(`Expected ${count} e-mail(s) to ${to}${subject ? ` matching ${subject}` : ''}, found ${mails.length} after ${timeoutMs} ms`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** The newest message to `to` (optionally matching `subject`), waiting for it to arrive. */
export async function waitForMail(to: string, subject?: RegExp, timeoutMs = 15_000): Promise<Mail> {
  return (await waitForMails(to, 1, subject, timeoutMs)).at(-1)!;
}

/** Number of messages Mailpit holds for an address. */
export async function mailCount(to: string): Promise<number> {
  const list = (await (await fetch(`${LIVE.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json()) as { messages: unknown[] };
  return list.messages.length;
}

/** The first http link of a message body. */
export function linkIn(mail: Mail): string {
  const m = /https?:\/\/\S+/.exec(mail.text);
  if (!m) throw new Error(`No link in the e-mail "${mail.subject}": ${mail.text}`);
  return m[0];
}

// ---- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) {
    value = (value << 5) | B32.indexOf(c); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export function totpAt(secret: string, step: number): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', base32Decode(secret)).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}
const used = new Map<string, number>();
/**
 * A code the server has not seen yet: it refuses a step it already accepted (and any older one) and tolerates one step either way, so the
 * next code is the one for the step after the last used. When that step is still more than one ahead of the clock, wait for it.
 */
export async function nextTotp(secret: string): Promise<string> {
  const now = () => Math.floor(Date.now() / 30_000);
  const step = Math.max((used.get(secret) ?? -1) + 1, now());
  while (step > now() + 1) await new Promise((r) => setTimeout(r, 1000));
  used.set(secret, step);
  return totpAt(secret, step);
}

// ---- UI steps ----
export async function signUpThroughUi(page: Page, email: string, opts: { name?: string; org?: string } = {}): Promise<void> {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Name (optional)', { exact: true }).fill(opts.name ?? 'Live Tester');
  await page.getByLabel('Organization name (optional)').fill(opts.org ?? 'Live Org');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
}

export async function logInThroughUi(page: Page, email: string, password = PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

export async function logOutThroughUi(page: Page): Promise<void> {
  const signOut = page.getByRole('button', { name: 'Sign out' });
  if (!(await signOut.isVisible())) await page.getByRole('button', { name: 'Account' }).first().click(); // the menu may still be open from an earlier check
  await signOut.click();
  await expect(page).toHaveURL(/\/login/);
}

/** Enables TOTP from the account page of a signed-in user; returns the shared secret. */
export async function enableTotpThroughUi(page: Page): Promise<string> {
  await page.goto('/account');
  await page.getByRole('button', { name: 'Enable two-factor' }).click();
  const secret = (await page.locator('code.secret').textContent())!.trim();
  await page.getByLabel('Code', { exact: true }).fill(await nextTotp(secret));
  await page.getByRole('button', { name: 'Confirm and enable' }).click();
  await expect(page.getByText('Two-factor enabled')).toBeVisible();
  return secret;
}

/** SQL as the database owner (bypasses row level security), for the state the UI cannot reset. */
export async function ownerSql(sql: string, params: unknown[] = []): Promise<void> {
  try { process.loadEnvFile(resolve(__dirname, '../../server/.env')); } catch { /* variables may come from the environment */ }
  const url = process.env['DATABASE_MIGRATE_URL'];
  if (!url) throw new Error('DATABASE_MIGRATE_URL is not set (apps/server/.env)');
  const { Client } = createRequire(resolve(__dirname, '../../server/package.json'))('pg') as { Client: new (o: { connectionString: string }) => { connect(): Promise<void>; end(): Promise<void>; query(sql: string, params: unknown[]): Promise<unknown> } };
  const c = new Client({ connectionString: url });
  await c.connect();
  try { await c.query(sql, params); } finally { await c.end(); }
}
