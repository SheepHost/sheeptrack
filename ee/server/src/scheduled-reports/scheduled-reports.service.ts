import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AnalyticsService, type QueryType } from '@sheeptrack/server/analytics/analytics.service.js';
import { config } from '@sheeptrack/server/config.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { limiter } from '@sheeptrack/server/core/limit.js';
import { withAdvisoryLock } from '@sheeptrack/server/core/lock.js';
import { MailerService } from '@sheeptrack/server/core/mailer.service.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import { maskEmail } from '@sheeptrack/server/core/redact.js';
import { RateLimiter } from '@sheeptrack/server/core/rate-limiter.js';
import type { Principal, TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { CapabilityRequiredException, type Restriction } from '@sheeptrack/server/auth/capabilities.js';
import { Restrictions } from '@sheeptrack/server/auth/restrictions.service.js';
import { TooManyRequestsException } from '@sheeptrack/server/core/too-many-requests.js';
import type { ReportSchedule } from '@sheeptrack/server/generated/prisma/client.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { mailLang, translator, type Lang } from './i18n.js';
import { oneLine, renderReport, type ReportModel } from './render.js';
import { nextSlot, periodDays, periodFor, type Frequency, type Period, type SlotRule } from './slots.js';
import { denied, summarize, unavailable, type WidgetSummary } from './summary.js';
import { signUnsubscribe } from './token.js';

/** Limits that keep a report from becoming a mail bomb: they apply to the organization, whoever creates the schedules. */
export const MAX_SCHEDULES_PER_DASHBOARD = 10;
export const MAX_SCHEDULES_PER_ORG = 100;
export const MAX_RECIPIENTS = 50;
/** After a send, a changed time or a resume cannot bring the next one closer than this: editing a schedule must not be a way to send the report again and again. */
export const MIN_GAP_MS = { weekly: 6 * 86_400_000, monthly: 27 * 86_400_000 } as const;

/** Who is asking: e-mail addresses of other members are for administrators only (the organization's member list is, too). */
export interface Viewer { id?: string; seeEmails: boolean }
/** A slot later than this is dropped, not sent: a Monday report that arrives on Wednesday is stale (server down, module back after days). */
export const LATE_MS = 24 * 3_600_000;
export const MAX_ATTEMPTS = 3;
/** Mails of one slot sent at the same time. */
const SEND_CONCURRENCY = 2;
/** Wait between two attempts to send to the same recipient. */
export const RETRY_GAP_MS = 5 * 60_000;
const TICK_MS = 60_000;
const WIDGET_TIMEOUT_MS = 60_000;
const KEEP_DELIVERIES_DAYS = 90;
/** Widgets whose figures have a previous period to compare with; the other analyses show the period only. */
const COMPARED = new Set(['trends', 'funnel', 'web']);
export const TEST_BURST = 5;
const TEST_PER_SECOND = TEST_BURST / 600; // 5 test mails per 10 minutes and user

export type ScheduleError = 'module_required' | 'missed' | 'send_failed' | 'no_recipients' | 'dashboard_empty';
export interface ScheduleInput { frequency: Frequency; weekday?: number | null; hour: number; timeZone: string; recipients: string[]; enabled?: boolean }
export type SchedulePatch = Partial<ScheduleInput>;
export interface TestInput { frequency?: Frequency; timeZone?: string }

const bad = (message: string, reason: string, field?: string) => new BadRequestException({ statusCode: 400, message, reason, field });
const ruleOf = (s: Pick<ReportSchedule, 'frequency' | 'weekday' | 'hour' | 'timeZone'>): SlotRule => ({ frequency: s.frequency as Frequency, weekday: s.weekday, hour: s.hour, timeZone: s.timeZone });

/** `denied`: the recipient's custom role refuses this widget (CapabilityRequiredException), as the dashboard would for them. */
interface RawWidget { id: string; title: string; type: string; result?: unknown; previous?: unknown; failed: boolean; denied?: boolean }
interface SavedWidget { id?: string; title?: string; type?: string; params?: unknown }
interface Loaded { name: string; projectName: string; orgName: string; widgets: SavedWidget[] }
interface Collected { name: string; projectName: string; orgName: string; widgets: RawWidget[]; period: Period }
/** The report a recipient may see, by their restriction: built once per distinct restriction of a run, shared by everyone who has it. */
type ReportFor = (restriction: Restriction | null) => Promise<Collected>;

/**
 * Recipients whose restrictions remove the same capabilities see the same report (the analyses read nothing else of it), so the widgets
 * run once per key and not once per person. No restriction and a restriction that removes nothing visible still get different keys.
 */
export const restrictionKey = (r: Restriction | null): string => (r ? `removed:${[...r.removed].sort((a, b) => a.localeCompare(b)).join(',')}` : 'none');

/** The tenant a widget runs with for a recipient: their organization, the project, and their custom role there (null when unrestricted). */
export const reportTenant = (orgId: string, projectId: string, restriction: Restriction | null): TenantStore => ({ orgId, projectId, restriction });

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ms); timer.unref(); })]).finally(() => clearTimeout(timer));
}

/** The saved params of a widget run over a fixed period: the relative window ("last 30 days") is replaced, what the widget filters on is kept. */
export function paramsFor(params: unknown, from: Date, to: Date): Record<string, unknown> {
  const p = (params && typeof params === 'object' ? params : {}) as Record<string, unknown>;
  const saved = (p.filters && typeof p.filters === 'object' ? p.filters : {}) as Record<string, unknown>;
  const { lastDays: _d, lastHours: _h, dateFrom: _f, dateTo: _t, ...kept } = saved;
  const out: Record<string, unknown> = { ...p, filters: { ...kept, dateFrom: from.toISOString(), dateTo: to.toISOString() } };
  delete out.compare; // the previous period is a run of its own, so that a month is compared with the month before it, not with 31 days
  return out;
}

/**
 * Dashboards sent by e-mail on a schedule. A tick every minute finds the schedules whose slot has come (`due_report_schedules`, across
 * organizations), and for each one, under an advisory lock, claims one `report_deliveries` row per recipient before sending: two instances,
 * a retry or a restart in the middle of a run never send the same slot to the same person twice.
 */
@Injectable()
export class ScheduledReportsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('ScheduledReports');
  private ticking = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly testLimit = new RateLimiter();

  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly mailer: MailerService,
    private readonly analytics: AnalyticsService, @Inject(MODULE_GATE) private readonly gate: ModuleGate,
    private readonly restrictions: Restrictions,
  ) {}

  // A plain timer rather than @nestjs/schedule: ee/ declares no dependency on it, and the lock per schedule already keeps replicas apart.
  onModuleInit() { this.timer = setInterval(() => void this.tick(), TICK_MS); this.timer.unref(); }
  onModuleDestroy() { clearInterval(this.timer); }

  // ---- reading and editing ----

  private async dashboard(orgId: string, projectId: string, dashboardId: string) {
    const d = await this.prisma.withOrg(orgId, (tx) => tx.dashboard.findFirst({ where: { id: dashboardId, projectId } }));
    if (!d) throw new NotFoundException();
    return d;
  }

  /** Members of the organization a report can go to. Free e-mail addresses are not accepted anywhere: that would turn a report into a spam relay. */
  async candidates(orgId: string, viewer: Viewer) {
    const rows = await this.prisma.membership.findMany({ where: { organizationId: orgId }, include: { user: { select: { id: true, email: true, name: true } } }, orderBy: { createdAt: 'asc' } });
    return rows.map((m) => ({ userId: m.user.id, email: this.shown(m.user.id, m.user.email, viewer), name: m.user.name }));
  }

  private shown(userId: string, email: string, viewer: Viewer): string {
    return viewer.seeEmails || userId === viewer.id ? email : maskEmail(email);
  }

  /**
   * Adds people to a schedule. Someone who opted out of this dashboard (from any of its schedules, even one since deleted) is added already
   * unsubscribed. `selfId` is the person saving a new schedule: ticking their own box is how they subscribe again.
   */
  private async addRecipients(tx: Tx, orgId: string, dashboardId: string, scheduleId: string, userIds: string[], selfId?: string) {
    if (selfId && userIds.includes(selfId)) await tx.reportOptOut.deleteMany({ where: { dashboardId, userId: selfId } });
    const out = new Set((await tx.reportOptOut.findMany({ where: { dashboardId, userId: { in: userIds } }, select: { userId: true } })).map((o) => o.userId));
    const now = new Date();
    await tx.reportRecipient.createMany({ data: userIds.map((userId) => ({ scheduleId, userId, organizationId: orgId, unsubscribedAt: out.has(userId) ? now : null })), skipDuplicates: true });
  }

  private async view(orgId: string, rows: ReportSchedule[], viewer: Viewer) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const recipients = await this.prisma.withOrg(orgId, (tx) => tx.reportRecipient.findMany({ where: { scheduleId: { in: ids } }, orderBy: { createdAt: 'asc' } }));
    const members = await this.prisma.membership.findMany({ where: { organizationId: orgId, userId: { in: [...new Set(recipients.map((r) => r.userId))] } }, include: { user: { select: { id: true, email: true, name: true } } } });
    const byUser = new Map(members.map((m) => [m.userId, m.user]));
    return rows.map((r) => ({
      id: r.id, dashboardId: r.dashboardId, frequency: r.frequency as Frequency, weekday: r.weekday, hour: r.hour, timeZone: r.timeZone, enabled: r.enabled,
      nextRunAt: r.nextRunAt, lastAttemptAt: r.lastAttemptAt, lastSentAt: r.lastSentAt, lastError: r.lastError, createdAt: r.createdAt,
      // Someone who left the organization is not shown and does not get the report (the sender checks it again).
      recipients: recipients.filter((x) => x.scheduleId === r.id && byUser.has(x.userId)).map((x) => ({ userId: x.userId, email: this.shown(x.userId, byUser.get(x.userId)!.email, viewer), name: byUser.get(x.userId)!.name, unsubscribed: x.unsubscribedAt !== null })),
    }));
  }

  async list(orgId: string, projectId: string, dashboardId: string, viewer: Viewer) {
    await this.dashboard(orgId, projectId, dashboardId);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.reportSchedule.findMany({ where: { dashboardId }, orderBy: { createdAt: 'asc' } }));
    return this.view(orgId, rows, viewer);
  }

  private async assertMembers(orgId: string, ids: string[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) throw bad('Pick at least one recipient', 'invalid', 'recipients');
    if (unique.length > MAX_RECIPIENTS) throw bad(`A report goes to ${MAX_RECIPIENTS} people at most`, 'limit_reached', 'recipients');
    const found = await this.prisma.membership.count({ where: { organizationId: orgId, userId: { in: unique } } });
    if (found !== unique.length) throw bad('Recipients must be members of the organization', 'invalid_recipient', 'recipients');
    return unique;
  }

  private checkRule(frequency: Frequency, weekday: number | null | undefined) {
    if (frequency === 'weekly' && !(Number.isInteger(weekday) && weekday! >= 1 && weekday! <= 7)) throw bad('A weekly report needs a day of the week (1 to 7)', 'invalid', 'weekday');
  }

  async create(orgId: string, projectId: string, dashboardId: string, principal: Principal | undefined, dto: ScheduleInput, viewer: Viewer) {
    await this.dashboard(orgId, projectId, dashboardId);
    this.checkRule(dto.frequency, dto.weekday);
    const recipients = await this.assertMembers(orgId, dto.recipients);
    const weekday = dto.frequency === 'weekly' ? dto.weekday! : null;
    const lockKey = `sheeptrack.report-schedules:${orgId}`;
    const created = await this.prisma.withOrg(orgId, async (tx) => {
      // One lock per organization: two creations at once cannot both pass the count.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      if ((await tx.reportSchedule.count({ where: { dashboardId } })) >= MAX_SCHEDULES_PER_DASHBOARD) throw bad(`A dashboard holds at most ${MAX_SCHEDULES_PER_DASHBOARD} schedules`, 'limit_reached');
      if ((await tx.reportSchedule.count()) >= MAX_SCHEDULES_PER_ORG) throw bad(`An organization holds at most ${MAX_SCHEDULES_PER_ORG} schedules`, 'limit_reached');
      const row = await tx.reportSchedule.create({
        data: {
          organizationId: orgId, projectId, dashboardId, frequency: dto.frequency, weekday, hour: dto.hour, timeZone: dto.timeZone, enabled: dto.enabled ?? true,
          nextRunAt: nextSlot({ frequency: dto.frequency, weekday, hour: dto.hour, timeZone: dto.timeZone }, new Date()), createdBy: principal?.kind === 'user' ? principal.id : undefined,
        },
      });
      await this.addRecipients(tx, orgId, dashboardId, row.id, recipients, principal?.kind === 'user' ? principal.id : undefined);
      await this.audit.log(orgId, principal, 'report_schedule.create', row.id, { dashboardId, frequency: dto.frequency, hour: dto.hour, timeZone: dto.timeZone, recipients: recipients.length }, tx);
      return row;
    });
    return (await this.view(orgId, [created], viewer))[0];
  }

  async update(orgId: string, projectId: string, dashboardId: string, id: string, principal: Principal | undefined, dto: SchedulePatch, viewer: Viewer) {
    await this.dashboard(orgId, projectId, dashboardId);
    // Pausing and removing stay open to an organization that lost the module (it cannot send anyway); anything else needs it.
    const pauseOnly = Object.keys(dto).length > 0 && Object.keys(dto).every((k) => k === 'enabled') && dto.enabled === false;
    if (!pauseOnly) await this.gate.assert(orgId, 'scheduled_reports');
    const recipients = dto.recipients ? await this.assertMembers(orgId, dto.recipients) : undefined;
    const row = await this.prisma.withOrg(orgId, async (tx) => {
      const cur = await tx.reportSchedule.findFirst({ where: { id, dashboardId } });
      if (!cur) throw new NotFoundException();
      const frequency = dto.frequency ?? (cur.frequency as Frequency);
      const weekday = frequency === 'weekly' ? (dto.weekday ?? cur.weekday) : null;
      this.checkRule(frequency, weekday);
      const hour = dto.hour ?? cur.hour, timeZone = dto.timeZone ?? cur.timeZone;
      const timingChanged = frequency !== cur.frequency || weekday !== cur.weekday || hour !== cur.hour || timeZone !== cur.timeZone;
      const enabled = dto.enabled ?? cur.enabled;
      // New timing, or back on after a pause: the next slot is counted from now, so a report that was due while paused is not sent late.
      const rearm = timingChanged || (enabled && !cur.enabled);
      const updated = await tx.reportSchedule.update({
        where: { id },
        data: { frequency, weekday, hour, timeZone, enabled, ...(rearm ? { nextRunAt: rearmedSlot({ frequency, weekday, hour, timeZone }, cur.lastSentAt), lastError: null } : {}) },
      });
      if (recipients) {
        // Someone who unsubscribed stays unsubscribed: when the list is saved again, and when they are removed and added back (the opt-out is kept per dashboard).
        await tx.reportRecipient.deleteMany({ where: { scheduleId: id, userId: { notIn: recipients } } });
        await this.addRecipients(tx, orgId, dashboardId, id, recipients);
      }
      await this.audit.log(orgId, principal, 'report_schedule.update', id, { dashboardId, fields: Object.keys(dto), ...(recipients ? { recipients: recipients.length } : {}) }, tx);
      return updated;
    });
    return (await this.view(orgId, [row], viewer))[0];
  }

  async remove(orgId: string, projectId: string, dashboardId: string, id: string, principal: Principal | undefined) {
    await this.dashboard(orgId, projectId, dashboardId);
    await this.prisma.withOrg(orgId, async (tx) => {
      const n = await tx.reportSchedule.deleteMany({ where: { id, dashboardId } });
      if (!n.count) throw new NotFoundException();
      await this.audit.log(orgId, principal, 'report_schedule.delete', id, { dashboardId }, tx);
    });
  }

  // ---- building a report ----

  /** The dashboard and the names the mail shows; null when the dashboard (or the organization) is gone. */
  private async load(orgId: string, projectId: string, dashboardId: string): Promise<Loaded | null> {
    const found = await this.prisma.withOrg(orgId, async (tx) => ({
      d: await tx.dashboard.findFirst({ where: { id: dashboardId, projectId }, include: { project: { select: { name: true } } } }),
      org: await tx.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
    }));
    if (!found.d || !found.org) return null;
    const widgets = (Array.isArray(found.d.widgets) ? found.d.widgets : []) as SavedWidget[];
    return { name: found.d.name, projectName: found.d.project.name, orgName: found.org.name, widgets };
  }

  /**
   * Runs the widgets of the dashboard over the period (two at a time, a failing one does not stop the others), with the rights of a
   * recipient: `restriction` is their custom role on the project. The analyses apply it as they do in the dashboard: a widget that needs
   * personal data their role removed comes back `denied`, a correlation leaves out its property values. Never with the server's rights.
   */
  private async collect(loaded: Loaded, orgId: string, projectId: string, dashboardId: string, period: Period, restriction: Restriction | null): Promise<Collected> {
    const tenant = reportTenant(orgId, projectId, restriction);
    const slot = limiter(2);
    const run = (type: string, params: unknown, from: Date, to: Date, comparedTo?: Date) => withTimeout(this.analytics.run(projectId, type as QueryType, paramsFor(params, from, to), orgId, { tenant, comparedTo, revenue: false }), WIDGET_TIMEOUT_MS);
    const widgets = await Promise.all(loaded.widgets.map((w, i) => slot(async (): Promise<RawWidget> => {
      const head = { id: w.id ?? String(i), title: String(w.title ?? ''), type: String(w.type ?? '') };
      try {
        const result = await run(head.type, w.params, period.from, period.to);
        let previous: unknown;
        // The comparison is a bonus: when it fails the widget still goes out with its figures.
        if (COMPARED.has(head.type)) previous = await run(head.type, w.params, period.previousFrom, period.previousTo, period.to).catch(() => undefined);
        return { ...head, result, previous, failed: false };
      } catch (e) {
        if (e instanceof CapabilityRequiredException) return { ...head, failed: false, denied: true };
        this.log.warn(`widget "${head.id}" of dashboard ${dashboardId} failed: ${(e as Error).message}`);
        return { ...head, failed: true };
      }
    })));
    return { name: loaded.name, projectName: loaded.projectName, orgName: loaded.orgName, widgets, period };
  }

  /** Builds the report once per distinct restriction among the recipients of a run (see {@link restrictionKey}), on first use. */
  private reportsFor(loaded: Loaded, orgId: string, projectId: string, dashboardId: string, period: Period): ReportFor {
    const built = new Map<string, Promise<Collected>>();
    return (restriction) => {
      const key = restrictionKey(restriction);
      let report = built.get(key);
      if (!report) { report = this.collect(loaded, orgId, projectId, dashboardId, period, restriction); built.set(key, report); }
      return report;
    };
  }

  /**
   * The custom role a recipient has on the project right now (the project's one replaces the organization's), read at every attempt: a
   * role changed, taken away or deleted (its members move to the replacement) since the schedule was saved applies to this mail. A role
   * the server cannot read gives the strictest fallback. `undefined`: no longer a member, they get nothing.
   */
  private async restrictionOf(orgId: string, projectId: string, userId: string): Promise<Restriction | null | undefined> {
    const access = await this.restrictions.access(userId, orgId, projectId);
    return access ? this.restrictions.of(orgId, access.customRoleId) : undefined;
  }

  private model(c: Collected, lang: Lang, x: { frequency: Frequency; timeZone: string; orgId: string; projectId: string; dashboardId: string; unsubscribeUrl: string | null; isTest: boolean }): ReportModel {
    // Summaries are written in the recipient's language (labels of the figures), the numbers are the same for everyone.
    const t = translator(lang);
    const summaryOf = (w: RawWidget): WidgetSummary => {
      if (w.denied) return denied(w.title, w.type);
      if (w.failed) return unavailable(w.title, w.type);
      const previous = COMPARED.has(w.type) ? w.previous : undefined;
      return summarize(w.type, w.title, w.result, previous, t);
    };
    const widgets: WidgetSummary[] = c.widgets.map(summaryOf);
    return {
      lang, frequency: x.frequency, dashboardName: c.name, projectName: c.projectName, orgName: c.orgName, period: periodDays(c.period, x.timeZone), widgets,
      emptyDashboard: c.widgets.length === 0, unsubscribeUrl: x.unsubscribeUrl, isTest: x.isTest,
      openUrl: `${config.publicUrl}/dashboards/${x.dashboardId}?org=${x.orgId}&project=${x.projectId}`,
    };
  }

  private async deliver(to: string, m: ReportModel) {
    const r = renderReport(m);
    const headers = m.unsubscribeUrl ? { 'List-Unsubscribe': `<${m.unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : undefined;
    await this.mailer.send(to, oneLine(r.subject, 200), r.text, { html: r.html, headers });
  }

  // ---- test mail ----

  /** Sends the report to the person who asks, for the period a schedule of this kind would cover now. Schedules and their slots are not touched. */
  /** `restriction`: the requester's custom role on the project, as the guard resolved it; they see what their role lets them see. */
  async sendTest(orgId: string, projectId: string, dashboardId: string, principal: Principal | undefined, dto: TestInput, restriction: Restriction | null): Promise<{ sent: true }> {
    if (principal?.kind !== 'user' || principal.support) throw new ForbiddenException('A test mail goes to the signed-in person: use a session, not an API key');
    await this.dashboard(orgId, projectId, dashboardId);
    const wait = this.testLimit.take(`test:${principal.id}`, TEST_PER_SECOND, TEST_BURST);
    if (wait) throw new TooManyRequestsException(wait, `Too many test mails: try again in ${wait} s`);
    const user = await this.prisma.user.findUnique({ where: { id: principal.id }, select: { email: true, language: true } });
    if (!user) throw new NotFoundException();
    const frequency = dto.frequency ?? 'weekly', timeZone = dto.timeZone ?? 'UTC';
    const loaded = await this.load(orgId, projectId, dashboardId);
    if (!loaded) throw new NotFoundException();
    const c = await this.collect(loaded, orgId, projectId, dashboardId, periodFor(frequency, new Date(), timeZone), restriction);
    await this.deliver(user.email, this.model(c, mailLang(user.language), { frequency, timeZone, orgId, projectId, dashboardId, unsubscribeUrl: null, isTest: true }));
    await this.audit.log(orgId, principal, 'report_schedule.test', dashboardId, { frequency });
    return { sent: true };
  }

  // ---- the scheduled run ----

  /** Handles every schedule whose slot has come. Safe to call from several instances at once. */
  async tick(now = new Date()): Promise<number> {
    if (this.ticking) return 0;
    this.ticking = true;
    let handled = 0;
    try {
      const due = await this.prisma.$queryRaw<{ organization_id: string; schedule_id: string }[]>`SELECT organization_id, schedule_id FROM due_report_schedules(200, ${now}::timestamptz)`;
      for (const { organization_id: orgId, schedule_id: id } of due) {
        try {
          const got = await withAdvisoryLock(`report-schedule.${id}`, async () => { await this.runLocked(orgId, id, now); });
          if (got) handled++;
        } catch (e) { this.log.error(`report schedule ${id} failed: ${(e as Error).message}`); }
      }
    } finally { this.ticking = false; }
    return handled;
  }

  /** Moves the schedule to its next slot, only if it still sits on `slot` (an edit made meanwhile keeps the slot it chose). */
  private async advance(orgId: string, s: ReportSchedule, slot: Date, now: Date, patch: { lastError: ScheduleError | null; sent: boolean }) {
    const next = nextSlot(ruleOf(s), new Date(Math.max(now.getTime(), slot.getTime())));
    await this.prisma.withOrg(orgId, (tx) => tx.reportSchedule.updateMany({
      where: { id: s.id, nextRunAt: slot },
      data: { nextRunAt: next, lastAttemptAt: now, lastError: patch.lastError, ...(patch.sent ? { lastSentAt: now } : {}) },
    }));
  }

  private async runLocked(orgId: string, id: string, now: Date) {
    const s = await this.prisma.withOrg(orgId, (tx) => tx.reportSchedule.findUnique({ where: { id } }));
    // Read again under the lock: another instance may have finished this very slot between the query and the lock.
    if (!s || !s.enabled || s.nextRunAt.getTime() > now.getTime()) return;
    const slot = s.nextRunAt;
    if (!(await this.gate.has(orgId, 'scheduled_reports'))) return this.advance(orgId, s, slot, now, { lastError: 'module_required', sent: false });
    if (now.getTime() - slot.getTime() > LATE_MS) return this.advance(orgId, s, slot, now, { lastError: 'missed', sent: false });

    const members = await this.activeMembers(orgId, id);
    if (!members.length) return this.advance(orgId, s, slot, now, { lastError: 'no_recipients', sent: false });

    // One row per (slot, person), created before anything is sent: the unique key decides who sends, and a row already `sent` is never sent again.
    await this.prisma.withOrg(orgId, (tx) => tx.reportDelivery.createMany({ data: members.map((m) => ({ scheduleId: id, slot, userId: m.userId, organizationId: orgId })), skipDuplicates: true }));
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.reportDelivery.findMany({ where: { scheduleId: id, slot, userId: { in: members.map((m) => m.userId) } } }));
    const ready = rows.filter((r) => r.state === 'pending' && (r.attempts === 0 || now.getTime() - r.updatedAt.getTime() >= RETRY_GAP_MS));
    let sent = rows.filter((r) => r.state === 'sent').length, failed = rows.filter((r) => r.state === 'failed').length, skipped = 0;

    if (ready.length) {
      const loaded = await this.load(orgId, s.projectId, s.dashboardId);
      if (!loaded?.widgets.length) {
        // No dashboard any more, or one without widgets: nothing to send, and the people still waiting are given up on.
        if (loaded) await this.prisma.withOrg(orgId, (tx) => tx.reportDelivery.updateMany({ where: { scheduleId: id, slot, state: 'pending' }, data: { state: 'failed', error: 'dashboard_empty' } }));
        return this.advance(orgId, s, slot, now, { lastError: 'dashboard_empty', sent: false });
      }
      const reportFor = this.reportsFor(loaded, orgId, s.projectId, s.dashboardId, periodFor(s.frequency as Frequency, slot, s.timeZone));
      const byUser = new Map(members.map((m) => [m.userId, m.user]));
      // A few at a time: each recipient has their own delivery row, so they do not depend on each other.
      const slotFor = limiter(SEND_CONCURRENCY);
      const outcomes = await Promise.all(ready.map((row) => slotFor(() => this.sendOne(orgId, s, slot, reportFor, row, byUser.get(row.userId)!))));
      sent += outcomes.filter((o) => o === 'sent').length;
      failed += outcomes.filter((o) => o === 'failed').length;
      skipped = outcomes.filter((o) => o === 'skipped').length;
    }

    const open = rows.length - sent - failed - skipped; // still pending: waiting for their next attempt
    if (open > 0) {
      // Not finished: the slot stays due, the next ticks retry the people left once the gap has passed.
      await this.prisma.withOrg(orgId, (tx) => tx.reportSchedule.updateMany({ where: { id }, data: { lastAttemptAt: now, lastError: 'send_failed' } }));
      return;
    }
    await this.advance(orgId, s, slot, now, { lastError: outcomeError(sent, failed), sent: sent > 0 });
    await this.prisma.withOrg(orgId, (tx) => tx.reportDelivery.deleteMany({ where: { scheduleId: id, slot: { lt: new Date(slot.getTime() - KEEP_DELIVERIES_DAYS * 86_400_000) } } }));
  }

  /** People who can still receive it: members of the organization (someone removed meanwhile is skipped), not unsubscribed. */
  private async activeMembers(orgId: string, scheduleId: string) {
    const recipients = await this.prisma.withOrg(orgId, (tx) => tx.reportRecipient.findMany({ where: { scheduleId, unsubscribedAt: null }, select: { userId: true } }));
    return this.prisma.membership.findMany({
      where: { organizationId: orgId, userId: { in: recipients.map((r) => r.userId) } }, include: { user: { select: { id: true, email: true, language: true } } },
    });
  }

  /**
   * One recipient of one slot: counts the attempt, builds the report with their own rights, sends, and records how it went. Never throws.
   * `skipped`: they left the organization since the run started; their delivery row goes, nothing is sent.
   */
  private async sendOne(orgId: string, s: ReportSchedule, slot: Date, reportFor: ReportFor, row: { userId: string; attempts: number }, user: { email: string; language: string | null }): Promise<'sent' | 'failed' | 'retry' | 'skipped'> {
    const where = { scheduleId_slot_userId: { scheduleId: s.id, slot, userId: row.userId } };
    // Counted before the mail goes out: a crash while sending still uses up an attempt, so a broken recipient cannot be retried for ever.
    await this.prisma.withOrg(orgId, (tx) => tx.reportDelivery.update({ where, data: { attempts: { increment: 1 } } }));
    const token = signUnsubscribe({ orgId, scheduleId: s.id, userId: row.userId });
    const unsubscribeUrl = `${config.publicUrl}/api/v1/report-unsubscribe?token=${token}`;
    const x = { frequency: s.frequency as Frequency, timeZone: s.timeZone, orgId, projectId: s.projectId, dashboardId: s.dashboardId, unsubscribeUrl, isTest: false };
    try {
      const restriction = await this.restrictionOf(orgId, s.projectId, row.userId);
      if (restriction === undefined) {
        await this.prisma.withOrg(orgId, (tx) => tx.reportDelivery.delete({ where }));
        return 'skipped';
      }
      await this.deliver(user.email, this.model(await reportFor(restriction), mailLang(user.language), x));
      await this.setDelivery(orgId, s.id, slot, row.userId, { state: 'sent', error: null });
      return 'sent';
    } catch (e) {
      const final = row.attempts + 1 >= MAX_ATTEMPTS;
      this.log.warn(`report ${s.id}: sending to a recipient failed (attempt ${row.attempts + 1}/${MAX_ATTEMPTS}): ${(e as Error).message}`);
      await this.setDelivery(orgId, s.id, slot, row.userId, { state: final ? 'failed' : 'pending', error: oneLine((e as Error).message, 200) });
      return final ? 'failed' : 'retry';
    }
  }

  private setDelivery(orgId: string, scheduleId: string, slot: Date, userId: string, data: { state: 'pending' | 'sent' | 'failed'; error: string | null }) {
    return this.prisma.withOrg(orgId, (tx: Tx) => tx.reportDelivery.update({ where: { scheduleId_slot_userId: { scheduleId, slot, userId } }, data }));
  }

  // ---- unsubscribing (no session: the signed token is the proof) ----

  /** What the confirmation page shows: the dashboard of the link, and the language of the person. `null` for a link that points at nothing. */
  async unsubscribeInfo(orgId: string, scheduleId: string, userId: string): Promise<{ dashboard: string; dashboardId: string; lang: Lang; already: boolean } | null> {
    const row = await this.prisma.withOrg(orgId, (tx) => tx.reportRecipient.findUnique({ where: { scheduleId_userId: { scheduleId, userId } }, include: { schedule: { select: { dashboardId: true, dashboard: { select: { name: true } } } } } }));
    if (!row) return null;
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { language: true } });
    return { dashboard: row.schedule.dashboard.name, dashboardId: row.schedule.dashboardId, lang: mailLang(user?.language), already: row.unsubscribedAt !== null };
  }

  /** Idempotent: a second click, or a mail client that posts twice, ends in the same state. */
  async unsubscribe(orgId: string, scheduleId: string, userId: string): Promise<{ dashboard: string; dashboardId: string; lang: Lang; already: boolean } | null> {
    const info = await this.unsubscribeInfo(orgId, scheduleId, userId);
    if (!info) return null;
    if (!info.already) {
      await this.prisma.withOrg(orgId, async (tx) => {
        await tx.reportRecipient.updateMany({ where: { scheduleId, userId, unsubscribedAt: null }, data: { unsubscribedAt: new Date() } });
        await tx.reportOptOut.createMany({ data: [{ dashboardId: info.dashboardId, userId, organizationId: orgId }], skipDuplicates: true });
        await this.audit.log(orgId, `user:${userId}`, 'report_schedule.unsubscribe', scheduleId, {}, tx);
      });
    }
    return info;
  }
}

/** What a finished slot reports: a recipient given up on, or nobody left to send to (everyone left the organization during the run). */
function outcomeError(sent: number, failed: number): ScheduleError | null {
  if (failed) return 'send_failed';
  return sent ? null : 'no_recipients';
}

/** The first slot after now, but never closer than MIN_GAP_MS to the last report that went out. */
function rearmedSlot(rule: SlotRule, lastSentAt: Date | null): Date {
  const next = nextSlot(rule, new Date());
  if (!lastSentAt) return next;
  const floor = new Date(lastSentAt.getTime() + MIN_GAP_MS[rule.frequency]);
  return next >= floor ? next : nextSlot(rule, floor);
}
