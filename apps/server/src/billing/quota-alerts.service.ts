import { Injectable, Logger } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { config } from '../config.js';
import { runLocked } from '../core/lock.js';
import { MailerService } from '../core/mailer.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { UsageService, usagePeriod } from '../core/usage.service.js';
import { creditsAvailable, creditsUsable, type CreditFields } from './credits.js';
import { EntitlementsService } from './entitlements.service.js';
import { mailLocale, QUOTA_METRICS, quotaMail, type QuotaMetric } from './mail-text.js';
import { quotaAlerts, type QuotaAlert } from './quota-alerts.js';

/** A claim older than this whose mail never went out (every send failed, or the process died) is taken again. */
const RETRY_AFTER = '10 minutes';
const ORG_BATCH = 500;

const ORG_FIELDS = {
  id: true, name: true, status: true, deletionRequestedAt: true, plan: true,
  billingStatus: true, billingPlan: true, billingSeats: true, retainedPlan: true, retainedSeats: true, retainedUntil: true,
  creditsEnabled: true, creditBalance: true,
} as const;

/**
 * E-mails to the owners and admins of an organization when a monthly quota (events, replay sessions, replay storage) reaches 80 %
 * and 100 %: once per month, quota, threshold and quota value. Runs every 5 minutes on one instance (session lock); the claim row in
 * `quota_alerts` makes a second sender (another instance, a run that overlaps) a no-op anyway. Quotas only exist in multi mode.
 * Nothing on the ingestion path: the counters are read from org_usage, which lags by at most the 10 s flush of each instance.
 */
@Injectable()
export class QuotaAlertsService {
  private readonly log = new Logger('QuotaAlerts');

  constructor(
    private readonly prisma: PrismaService, private readonly usage: UsageService,
    private readonly entitlements: EntitlementsService, private readonly mailer: MailerService,
  ) {}

  @Interval(300_000)
  tick() {
    if (config.tenancyMode !== 'multi') return;
    return runLocked(this.log, 'quota_alerts', async () => { await this.run(); });
  }

  /** One pass over every organization with usage this month. Returns the alerts sent (tests). */
  async run(now = new Date()): Promise<{ orgId: string; metric: QuotaMetric; level: 80 | 100 }[]> {
    await this.usage.flush();
    const period = usagePeriod(now);
    const byOrg = await this.usageByOrg(period);
    const sent: { orgId: string; metric: QuotaMetric; level: 80 | 100 }[] = [];
    const ids = [...byOrg.keys()];
    // Batches, organizations, alerts and mails are handled one after the other on purpose: it keeps the load on the database and
    // the SMTP server flat, and the order of the mails of one organization stable.
    for (let i = 0; i < ids.length; i += ORG_BATCH) {
      const orgs = await this.prisma.organization.findMany({ where: { id: { in: ids.slice(i, i + ORG_BATCH) } }, select: ORG_FIELDS });
      for (const org of orgs) sent.push(...await this.alertOrg(org, period, byOrg.get(org.id)!));
    }
    return sent;
  }

  /** This month's usage of the quota metrics, per organization (zero values left out). */
  private async usageByOrg(period: string): Promise<Map<string, Record<string, number>>> {
    const rows = await this.prisma.$queryRaw<{ organization_id: string; metric: string; value: bigint }[]>`SELECT * FROM operator_usage(${period})`;
    const byOrg = new Map<string, Record<string, number>>();
    for (const r of rows) {
      if (!(QUOTA_METRICS as readonly string[]).includes(r.metric) || Number(r.value) <= 0) continue;
      const u = byOrg.get(r.organization_id) ?? {};
      u[r.metric] = Number(r.value);
      byOrg.set(r.organization_id, u);
    }
    return byOrg;
  }

  /** The alerts sent for one organization. A failure is logged and the next run tries again; it never stops the other organizations. */
  private async alertOrg(
    org: Parameters<EntitlementsService['limitsFor']>[0] & CreditFields & { id: string; name: string; deletionRequestedAt: Date | null },
    period: string, usage: Record<string, number>,
  ): Promise<{ orgId: string; metric: QuotaMetric; level: 80 | 100 }[]> {
    const sent: { orgId: string; metric: QuotaMetric; level: 80 | 100 }[] = [];
    if (org.deletionRequestedAt) return sent;
    try {
      const alerts = quotaAlerts(usage, await this.entitlements.limitsFor(org));
      for (const a of alerts) {
        if (await this.notify(org, period, a)) sent.push({ orgId: org.id, metric: a.metric, level: a.level });
      }
    } catch (e) {
      this.log.warn(`quota alerts of organization ${org.id} failed: ${(e as Error).message}`);
    }
    return sent;
  }

  /**
   * Claims the alert, then mails it. At 100 % the 80 % alert is claimed too, so a jump past both thresholds between two runs sends one
   * mail (the 100 % one). Returns true when a mail went out. When every send fails, `sent_at` stays null and the claim is taken again
   * after RETRY_AFTER; when at least one recipient got it, the alert counts as sent (no duplicate for the others).
   */
  private async notify(org: { id: string; name: string } & CreditFields, period: string, a: QuotaAlert): Promise<boolean> {
    const thresholds = a.level === 100 ? [80, 100] : [80];
    const claimed = await this.prisma.withOrg(org.id, (tx) => tx.$queryRaw<{ threshold: number }[]>`
      INSERT INTO quota_alerts (organization_id, period, metric, threshold, quota)
      SELECT ${org.id}::uuid, ${period}, ${a.metric}, t, ${a.limit}::bigint FROM unnest(${thresholds}::int[]) AS t
      ON CONFLICT (organization_id, period, metric, threshold, quota) DO UPDATE SET claimed_at = now()
        WHERE quota_alerts.sent_at IS NULL AND quota_alerts.claimed_at < now() - ${RETRY_AFTER}::interval
      RETURNING threshold`);
    if (!claimed.some((c) => c.threshold === a.level)) return false; // already sent (or being sent) at this level
    const to = await this.prisma.withOrg(org.id, (tx) => tx.membership.findMany({
      where: { organizationId: org.id, role: { in: ['owner', 'admin'] } }, select: { user: { select: { email: true, language: true } } },
    }));
    const url = `${config.publicUrl}/organization?tab=plan`;
    // On the hosted offer, the mail says whether credits keep ingestion going (on, positive balance) or could (paid plan).
    const hosted = this.entitlements.hosted;
    const credits = { creditsOn: hosted && creditsUsable(org), creditsAvailable: hosted && creditsAvailable(org) };
    let ok = 0;
    for (const m of to) {
      const mail = quotaMail({ locale: mailLocale(m.user.language), org: org.name, metric: a.metric, level: a.level, used: a.used, limit: a.limit, period, url, ...credits });
      try { await this.mailer.send(m.user.email, mail.subject, mail.text); ok++; }
      catch (e) { this.log.warn(`quota alert to a member of ${org.id} not sent: ${(e as Error).message}`); }
    }
    if (to.length && !ok) return false;
    await this.prisma.withOrg(org.id, (tx) => tx.quotaAlert.updateMany({
      where: { organizationId: org.id, period, metric: a.metric, quota: a.limit, threshold: { in: claimed.map((c) => c.threshold) } },
      data: { sentAt: new Date() },
    }));
    return true;
  }
}
