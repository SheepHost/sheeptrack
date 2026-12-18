import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { config } from '@sheeptrack/server/config.js';
import { MailerService } from '@sheeptrack/server/core/mailer.service.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { assertPublicUrl, boundedFetch, safeFetch } from '@sheeptrack/server/core/ssrf.js';
import { classifyDeliveryError, signature } from './alerts.logic.js';
import { langOf, renderEmail, type Lang, type NoticeCtx } from './alerts.messages.js';

const SEND_TIMEOUT_MS = 10_000;

/** Fetch for a Slack or webhook address typed by a member: the SSRF guard unless the operator trusts the instance's users (ALERTS_ALLOW_PRIVATE_TARGETS). */
const guardedFetch = (): typeof safeFetch => config.alerts.allowPrivateTargets
  ? boundedFetch((input, init) => fetch(input, { ...init, redirect: 'manual' }), { maxBytes: 64 * 1024, timeoutMs: SEND_TIMEOUT_MS })
  : safeFetch;

/** Why an address cannot receive notices, or null. https only (http too when the operator allows private targets), no credentials, a public address otherwise. */
export async function targetError(raw: string): Promise<string | null> {
  let u: URL;
  try { u = new URL(raw); } catch { return 'invalid_url'; }
  const priv = config.alerts.allowPrivateTargets;
  if (u.protocol !== 'https:' && !(priv && u.protocol === 'http:')) return 'https_required';
  if (u.username || u.password) return 'credentials_in_url';
  if (!u.hostname) return 'invalid_url';
  if (!priv) { try { await assertPublicUrl(u); } catch { return 'blocked_address'; } }
  return null;
}

export type SendResult = { ok: true } | { ok: false; code: string };

/** The three ways to reach people. Every one answers with a short code, never with what the remote side said. */
@Injectable()
export class AlertNotifier {
  private readonly log = new Logger('Alerts');
  constructor(private readonly prisma: PrismaService, private readonly mailer: MailerService) {}

  /** Language of the recipient, English when unknown. */
  async languageOf(userId: string | null | undefined): Promise<Lang> {
    if (!userId) return 'en';
    return langOf((await this.prisma.user.findUnique({ where: { id: userId }, select: { language: true } }))?.language);
  }

  /**
   * One e-mail per recipient, in the recipient's language. Addresses are read now, from the current members: a person who left the organization gets nothing.
   * `skip` = people who already got this notice (a retry sends only to the others). `done` lists everyone reached, `failed` how many were not.
   */
  async email(orgId: string, userIds: string[], ctx: NoticeCtx, skip: ReadonlySet<string> = new Set()): Promise<{ done: string[]; failed: number; code?: string }> {
    if (!config.smtpUrl) return { done: [], failed: userIds.length, code: 'smtp_not_configured' };
    const members = await this.prisma.membership.findMany({ where: { organizationId: orgId, userId: { in: userIds } }, select: { user: { select: { id: true, email: true, language: true } } } });
    const todo = members.map((m) => m.user).filter((u) => !skip.has(u.id));
    if (!members.length) return { done: [], failed: 0, code: 'no_recipient' };
    const done: string[] = [...skip].filter((id) => members.some((m) => m.user.id === id));
    let failed = 0;
    await Promise.all(todo.map(async (u) => {
      const mail = renderEmail(langOf(u.language), ctx);
      try { await this.mailer.send(u.email, mail.subject, mail.text); done.push(u.id); }
      catch (e) { failed++; this.log.warn(`e-mail of an alert not sent: ${(e as Error).message}`); }
    }));
    return { done, failed, ...(failed ? { code: 'smtp_error' } : {}) };
  }

  private async post(url: string, headers: Record<string, string>, body: string): Promise<SendResult> {
    const bad = await targetError(url);
    if (bad) return { ok: false, code: bad === 'blocked_address' ? 'blocked_address' : bad };
    try {
      const res = await guardedFetch()(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'SheepTrack-Alerts/1', ...headers }, body });
      void res.body?.cancel().catch(() => undefined); // the answer of the remote side is never read: it must not become a way to look at internal services
      if (res.status >= 200 && res.status < 300) return { ok: true };
      return { ok: false, code: res.status >= 300 && res.status < 400 ? 'redirect' : `http_${res.status}` };
    } catch (e) {
      return { ok: false, code: classifyDeliveryError(e) };
    }
  }

  slack(url: string, text: string): Promise<SendResult> {
    return this.post(url, {}, JSON.stringify({ text }));
  }

  /** POST of the JSON `payload`, signed with the rule's secret: `X-SheepTrack-Signature: t=<unix>,v1=<hmac-sha256 of "<t>.<body>">`. */
  webhook(url: string, secret: string, event: string, payload: object): Promise<SendResult> {
    const body = JSON.stringify(payload);
    const t = Math.floor(Date.now() / 1000);
    return this.post(url, { 'x-sheeptrack-event': event, 'x-sheeptrack-delivery': randomUUID(), 'x-sheeptrack-signature': signature(secret, t, body) }, body);
  }
}
