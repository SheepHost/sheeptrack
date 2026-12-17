import { randomBytes } from 'node:crypto';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { AnalyticsService } from '@sheeptrack/server/analytics/analytics.service.js';
import { config } from '@sheeptrack/server/config.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { decrypt, encrypt } from '@sheeptrack/server/core/crypto.js';
import { withAdvisoryLock } from '@sheeptrack/server/core/lock.js';
import { maskEmail } from '@sheeptrack/server/core/redact.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import type { Principal } from '@sheeptrack/server/core/tenant-context.js';
import { Prisma, type AlertRule } from '@sheeptrack/server/generated/prisma/client.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import type { AlertDefinitionDto, CreateAlertDto, TestAlertDto, UpdateAlertDto } from './alerts.dto.js';
import {
  EVAL_EVERY_MS, FUNNEL_MAX_STEPS, MAX_DELIVERY_ATTEMPTS, MAX_EMAIL_RECIPIENTS, MAX_RULES_PER_PROJECT, changePct as pctOf, hostHint, thresholdError, verdict,
  type AlertWindow, type Channel, type Definition, type Measure,
} from './alerts.logic.js';
import { measure, MeasureError } from './alerts.metrics.js';
import { renderSlack, type Lang, type NoticeCtx, type NoticeKind } from './alerts.messages.js';
import { AlertNotifier, targetError, type SendResult } from './alerts.notify.js';

const TICK_MS = 60_000;
const POOL = 4;
const TESTS_PER_MINUTE = 10;
/** Rules one organization gets evaluated per pass: a slow receiver of one organization cannot hold up the others for long. */
const PER_ORG_PER_TICK = 20;

/** A notice some channel could not deliver, kept on the rule and tried again at the next evaluations. */
interface Pending { kind: 'fired' | 'resolved'; value: number | null; previous: number | null; changePct: number | null; at: string; channels: Channel[]; emailDone: string[]; attempts: number }
type ChannelStatus = Partial<Record<Channel, { lastSentAt?: string; lastAttemptAt?: string; lastError?: string | null }>>;

const bad = (message: string, field?: string, reason?: string) => new BadRequestException({ statusCode: 400, message, field, reason });

/** Fields of the saved funnel an alert uses: its steps, conversion window and order. The period and the environment are the alert's own. */
function funnelOf(raw: unknown): { steps: unknown[]; windowSeconds?: number; order?: string } | null {
  if (!raw || typeof raw !== 'object') return null;
  const f = raw as Record<string, unknown>;
  return { steps: f.steps as unknown[], ...(f.windowSeconds === undefined ? {} : { windowSeconds: f.windowSeconds as number }), ...(f.order === undefined ? {} : { order: f.order as string }) };
}

/** Alert rules: definitions, notices, and the scheduled evaluation. */
@Injectable()
export class AlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Alerts');
  private ticking = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly tests = new Map<string, { n: number; resetAt: number }>();

  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly analytics: AnalyticsService,
    private readonly notifier: AlertNotifier, @Inject(MODULE_GATE) private readonly gate: ModuleGate,
  ) {}

  // A plain timer (like the S3 export): ee/ declares no dependency on @nestjs/schedule. Replicas are kept apart by an advisory lock.
  onModuleInit() { this.timer = setInterval(() => void this.tick(), TICK_MS); this.timer.unref(); }
  onModuleDestroy() { this.stopTimer(); }
  stopTimer() { clearInterval(this.timer); }

  // ---------- reading ----------

  view(r: AlertRule) {
    const status = (r.channelStatus ?? {}) as ChannelStatus;
    return {
      id: r.id, projectId: r.projectId, name: r.name, enabled: r.enabled,
      metric: r.metric, eventName: r.eventName, urlContains: r.urlContains, environment: r.environment, funnel: r.funnel,
      condition: r.condition, threshold: r.threshold, window: r.window,
      emailUserIds: r.emailUserIds,
      slack: r.slackUrlEnc ? { host: r.slackHint } : null,
      webhook: r.webhookUrlEnc ? { host: r.webhookHint } : null,
      state: r.state, stateSince: r.stateSince, lastValue: r.lastValue, lastPrevious: r.lastPrevious, lastEvaluatedAt: r.lastEvaluatedAt, lastEvalError: r.lastEvalError,
      delivery: {
        ...(r.emailUserIds.length ? { email: status.email ?? {} } : {}),
        ...(r.slackUrlEnc ? { slack: status.slack ?? {} } : {}),
        ...(r.webhookUrlEnc ? { webhook: status.webhook ?? {} } : {}),
      },
      pendingDelivery: !!r.pendingNotice,
      createdAt: r.createdAt, updatedAt: r.updatedAt,
    };
  }

  async list(orgId: string, projectId: string) {
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.alertRule.findMany({ where: { projectId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }));
    return rows.map((r) => this.view(r));
  }

  private async load(orgId: string, projectId: string, id: string): Promise<AlertRule> {
    const r = await this.prisma.withOrg(orgId, (tx) => tx.alertRule.findFirst({ where: { id, projectId } }));
    if (!r) throw new NotFoundException('Alert not found');
    return r;
  }

  async get(orgId: string, projectId: string, id: string) { return this.view(await this.load(orgId, projectId, id)); }

  /**
   * Members the e-mail can go to. The address is masked (j***@example.com): the full list of members is for admins only, and this route is open to every member
   * and to API keys with a write scope.
   */
  async recipients(orgId: string) {
    const ms = await this.prisma.membership.findMany({ where: { organizationId: orgId }, select: { role: true, user: { select: { id: true, email: true, name: true } } }, orderBy: { createdAt: 'asc' } });
    return ms.map((m) => ({ userId: m.user.id, email: maskEmail(m.user.email), name: m.user.name, role: m.role }));
  }

  // ---------- checking what a member sends ----------

  /** The definition as stored: fields of other metrics emptied, text trimmed. Throws 400 with the field that is wrong. */
  private async cleanDefinition(d: Partial<AlertDefinitionDto>): Promise<Definition & { funnel: object | null }> {
    const metric = d.metric!, condition = d.condition!, window = d.window!;
    const text = (v: string | null | undefined, field: string) => {
      const t = v?.trim() || null;
      // Control characters (a new line would add a line of its own to the e-mail) and NUL are refused.
      if (t && /[\u0000-\u001f\u007f]/.test(t)) throw bad('The text contains a character that is not allowed', field);
      return t;
    };
    const eventName = metric === 'event_count' ? text(d.eventName, 'eventName') : null;
    if (metric === 'event_count' && !eventName) throw bad('Choose the event to count', 'eventName');
    const urlContains = metric === 'pageviews' ? text(d.urlContains, 'urlContains') : null;
    let funnel: object | null = null;
    if (metric === 'funnel_conversion') {
      const f = funnelOf(d.funnel);
      if (!f || !Array.isArray(f.steps)) throw bad('Choose the funnel to watch', 'funnel');
      if (f.steps.length < 2 || f.steps.length > FUNNEL_MAX_STEPS) throw bad(`A funnel has 2 to ${FUNNEL_MAX_STEPS} steps`, 'funnel');
      const errs = await AnalyticsService.validateParams('funnel', f);
      if (errs.length) throw bad(`Funnel: ${errs.join('; ')}`, 'funnel');
      funnel = f;
    }
    const t = thresholdError({ metric, condition, threshold: d.threshold! });
    if (t) throw bad(t, 'threshold');
    return { metric, eventName, urlContains, environment: d.environment ?? null, funnel, condition, threshold: d.threshold!, window };
  }

  private async cleanRecipients(orgId: string, ids: string[] | undefined): Promise<string[]> {
    const wanted = [...new Set(ids ?? [])];
    if (wanted.length > MAX_EMAIL_RECIPIENTS) throw bad(`At most ${MAX_EMAIL_RECIPIENTS} recipients`, 'emailUserIds');
    if (!wanted.length) return [];
    const ms = await this.prisma.membership.findMany({ where: { organizationId: orgId, userId: { in: wanted } }, select: { userId: true } });
    if (ms.length !== wanted.length) throw bad('Recipients must be members of the organization', 'emailUserIds');
    return wanted;
  }

  private async cleanTarget(raw: string, field: 'slackUrl' | 'webhookUrl'): Promise<string> {
    const url = raw.trim();
    const code = await targetError(url);
    if (code) throw bad(TARGET_ERROR_TEXT[code] ?? 'This is not a valid address', field, code);
    return url;
  }

  private newSecret() { return `whsec_${randomBytes(24).toString('base64url')}`; }

  // ---------- writing ----------

  async create(orgId: string, projectId: string, principal: Principal | undefined, dto: CreateAlertDto) {
    if (!dto.name.trim()) throw bad('Give the alert a name', 'name');
    const def = await this.cleanDefinition(dto);
    const emailUserIds = await this.cleanRecipients(orgId, dto.emailUserIds);
    const slack = dto.slackUrl?.trim() ? await this.cleanTarget(dto.slackUrl, 'slackUrl') : null;
    const webhook = dto.webhookUrl?.trim() ? await this.cleanTarget(dto.webhookUrl, 'webhookUrl') : null;
    const secret = webhook ? this.newSecret() : null;
    const row = await this.prisma.withOrg(orgId, async (tx) => {
      await this.lockOrg(tx, orgId);
      if ((await tx.alertRule.count({ where: { projectId } })) >= MAX_RULES_PER_PROJECT) throw bad(`A project has at most ${MAX_RULES_PER_PROJECT} alerts`, 'limit', 'limit');
      const r = await tx.alertRule.create({
        data: {
          organizationId: orgId, projectId, name: dto.name.trim(), enabled: dto.enabled ?? true,
          metric: def.metric, eventName: def.eventName, urlContains: def.urlContains, environment: def.environment, funnel: (def.funnel ?? undefined) as Prisma.InputJsonValue | undefined,
          condition: def.condition, threshold: def.threshold, window: def.window, emailUserIds,
          ...(slack ? { slackUrlEnc: encrypt(slack), slackHint: hostHint(slack) } : {}),
          ...(webhook ? { webhookUrlEnc: encrypt(webhook), webhookHint: hostHint(webhook), webhookSecretEnc: encrypt(secret!) } : {}),
          createdBy: principal?.kind === 'user' ? principal.id : undefined,
        },
      });
      await this.syncFlag(tx, orgId);
      await this.audit.log(orgId, principal, 'alert.create', r.id, { name: r.name, metric: r.metric, condition: r.condition, window: r.window }, tx);
      return r;
    });
    return { ...this.view(row), ...(secret ? { webhookSecret: secret } : {}) };
  }

  async update(orgId: string, projectId: string, id: string, principal: Principal | undefined, dto: UpdateAlertDto) {
    if (dto.name !== undefined && !dto.name.trim()) throw bad('Give the alert a name', 'name');
    const cur = await this.load(orgId, projectId, id);
    const merged = {
      metric: dto.metric ?? (cur.metric as Definition['metric']), eventName: pick(dto.eventName, cur.eventName), urlContains: pick(dto.urlContains, cur.urlContains),
      environment: pick(dto.environment, cur.environment), funnel: pick(dto.funnel, cur.funnel as Record<string, unknown> | null),
      condition: dto.condition ?? (cur.condition as Definition['condition']), threshold: dto.threshold ?? cur.threshold, window: dto.window ?? (cur.window as AlertWindow),
    };
    const def = await this.cleanDefinition(merged);
    const emailUserIds = dto.emailUserIds ? await this.cleanRecipients(orgId, dto.emailUserIds) : cur.emailUserIds;
    const enabled = dto.enabled ?? cur.enabled;
    const changed = definitionChanged(def, cur) || enabled !== cur.enabled;
    const data: Prisma.AlertRuleUncheckedUpdateInput = {
      name: dto.name?.trim() ?? cur.name, enabled, metric: def.metric, eventName: def.eventName, urlContains: def.urlContains, environment: def.environment,
      funnel: (def.funnel ?? Prisma.DbNull) as Prisma.InputJsonValue, condition: def.condition, threshold: def.threshold, window: def.window, emailUserIds,
    };
    let secret: string | undefined;
    const slackRaw = targetValue(dto.slackUrl);
    const slack = slackRaw ? await this.cleanTarget(slackRaw, 'slackUrl') : slackRaw;
    const webhookRaw = targetValue(dto.webhookUrl);
    const webhook = webhookRaw ? await this.cleanTarget(webhookRaw, 'webhookUrl') : webhookRaw;
    Object.assign(data, targetColumns(slack, webhook));
    if (changed) Object.assign(data, { rev: { increment: 1 }, state: 'unknown', stateSince: null, lastValue: null, lastPrevious: null, lastEvalError: null, lastEvaluatedAt: null, pendingNotice: Prisma.DbNull });
    const row = await this.prisma.withOrg(orgId, async (tx) => {
      await this.lockOrg(tx, orgId);
      // A webhook needs a secret: decided on the row as it is now, so two edits at once never leave an address without one.
      if (webhook) {
        const now = await tx.alertRule.findUnique({ where: { id }, select: { webhookSecretEnc: true } });
        if (!now) throw new NotFoundException('Alert not found');
        if (!now.webhookSecretEnc) { secret = this.newSecret(); data.webhookSecretEnc = encrypt(secret); }
      }
      const r = await tx.alertRule.update({ where: { id }, data });
      await this.syncFlag(tx, orgId);
      await this.audit.log(orgId, principal, 'alert.update', id, { name: r.name, enabled: r.enabled, metric: r.metric, condition: r.condition, window: r.window }, tx);
      return r;
    });
    return { ...this.view(row), ...(secret ? { webhookSecret: secret } : {}) };
  }

  /** A new secret for the webhook; the old one stops working at once. Shown once, in this answer. */
  async rotateSecret(orgId: string, projectId: string, id: string, principal: Principal | undefined) {
    const cur = await this.load(orgId, projectId, id);
    if (!cur.webhookUrlEnc) throw bad('This alert has no webhook', 'webhookUrl');
    const secret = this.newSecret();
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.alertRule.update({ where: { id }, data: { webhookSecretEnc: encrypt(secret) }, select: { id: true } });
      await this.audit.log(orgId, principal, 'alert.webhook_secret_rotate', id, {}, tx);
    });
    return { webhookSecret: secret };
  }

  /** Allowed without the module: a lapsed organization can always clean up. */
  async remove(orgId: string, projectId: string, id: string, principal: Principal | undefined) {
    const cur = await this.load(orgId, projectId, id);
    await this.prisma.withOrg(orgId, async (tx) => {
      await this.lockOrg(tx, orgId);
      await tx.alertRule.delete({ where: { id }, select: { id: true } });
      await this.syncFlag(tx, orgId);
      await this.audit.log(orgId, principal, 'alert.delete', id, { name: cur.name }, tx);
    });
  }

  /** The scheduler finds organizations through this flag: true while one enabled rule exists. */
  private async lockOrg(tx: Tx, orgId: string) {
    // Writers of one organization's rules take turns: the count of the limit and the scheduler flag are read and written without a race.
    await tx.$queryRaw`SELECT id FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
  }

  private async syncFlag(tx: Tx, orgId: string) {
    const n = await tx.alertRule.count({ where: { organizationId: orgId, enabled: true } });
    await tx.organization.update({ where: { id: orgId }, data: { alertsEnabled: n > 0 }, select: { id: true } });
  }

  // ---------- live preview and tests ----------

  /** The value a definition has right now, and whether it would fire: the same reading the scheduled evaluation does. */
  async preview(orgId: string, projectId: string, dto: AlertDefinitionDto, now = new Date()) {
    const def = await this.cleanDefinition(dto);
    const m = await this.read(orgId, projectId, def, now);
    const v = verdict(def.condition, def.threshold, m);
    return { value: m.value, previous: m.previous, changePct: v.changePct, wouldFire: v.breached, evaluatedAt: now.toISOString() };
  }

  /** Reads the metric; a rule the analyses refuse is the member's mistake (400), a busy engine a 503 they can retry. */
  private async read(orgId: string, projectId: string, def: Definition, now: Date): Promise<Measure> {
    try { return await measure(this.analytics, orgId, projectId, def, now); }
    catch (e) {
      if (e instanceof MeasureError && e.code === 'invalid_rule') throw bad(e.message, undefined, 'invalid_rule');
      throw e;
    }
  }

  private allowTest(orgId: string, now = Date.now()): boolean {
    const t = this.tests.get(orgId);
    if (!t || t.resetAt <= now) { this.tests.set(orgId, { n: 1, resetAt: now + 60_000 }); return true; }
    return ++t.n <= TESTS_PER_MINUTE;
  }

  /**
   * Sends one test notice to one channel: what the body gives is tried in place of what is stored, so a channel can be checked before the rule is saved.
   * Answers with a code, never with what the remote side said. A test never changes the state of a rule or its delivery status.
   */
  async test(orgId: string, projectId: string, dto: TestAlertDto): Promise<SendResult> {
    if (!this.allowTest(orgId)) return { ok: false, code: 'too_many_tests' };
    const rule = dto.alertId ? await this.load(orgId, projectId, dto.alertId) : null;
    const project = await this.prisma.project.findUnique({ where: { id: projectId }, select: { name: true } });
    const ctx = this.ctxOf(rule, 'test', { value: rule?.lastValue ?? null, previous: rule?.lastPrevious ?? null }, project?.name ?? '', projectId, orgId, dto.name);
    if (dto.channel === 'email') return this.testEmail(orgId, dto, rule, ctx);
    const lang = await this.notifier.languageOf(rule?.createdBy);
    if (dto.channel === 'slack') return this.testSlack(dto, rule, lang, ctx);
    return this.testWebhook(dto, rule, projectId, ctx);
  }

  private async testEmail(orgId: string, dto: TestAlertDto, rule: AlertRule | null, ctx: NoticeCtx): Promise<SendResult> {
    const ids = await this.cleanRecipients(orgId, dto.emailUserIds ?? rule?.emailUserIds);
    if (!ids.length) return { ok: false, code: 'no_recipient' };
    const r = await this.notifier.email(orgId, ids, ctx);
    return r.code ? { ok: false, code: r.code } : { ok: true };
  }

  private async testSlack(dto: TestAlertDto, rule: AlertRule | null, lang: Lang, ctx: NoticeCtx): Promise<SendResult> {
    const url = dto.slackUrl?.trim() || (rule?.slackUrlEnc ? decrypt(rule.slackUrlEnc) : '');
    if (!url) return { ok: false, code: 'not_configured' };
    return this.notifier.slack(url, renderSlack(lang, ctx));
  }

  private async testWebhook(dto: TestAlertDto, rule: AlertRule | null, projectId: string, ctx: NoticeCtx): Promise<SendResult> {
    const url = dto.webhookUrl?.trim() || (rule?.webhookUrlEnc ? decrypt(rule.webhookUrlEnc) : '');
    if (!url) return { ok: false, code: 'not_configured' };
    // A new address is tried with a throwaway secret: the rule's own secret goes with the rule's own address.
    const secret = !dto.webhookUrl?.trim() && rule?.webhookSecretEnc ? decrypt(rule.webhookSecretEnc) : this.newSecret();
    return this.notifier.webhook(url, secret, 'alert.test', this.payload(ctx, rule, projectId, 'test'));
  }

  // ---------- notices ----------

  private link(orgId: string, projectId: string) { return `${config.publicUrl}/alerts?org=${orgId}&project=${projectId}`; }

  private ctxOf(rule: AlertRule | null, kind: NoticeKind, m: Measure & { changePct?: number | null }, project: string, projectId: string, orgId: string, name?: string): NoticeCtx {
    return {
      kind, project, value: m.value, previous: m.previous, changePct: m.changePct ?? pctOf(m.value, m.previous), link: this.link(orgId, projectId),
      rule: rule
        ? { name: rule.name, metric: rule.metric as Definition['metric'], eventName: rule.eventName, urlContains: rule.urlContains, condition: rule.condition as Definition['condition'], threshold: rule.threshold, window: rule.window as AlertWindow }
        : { name: name ?? 'Test', metric: 'event_count', eventName: 'example', condition: 'above', threshold: 100, window: 'hour' },
      ...(rule ? {} : { generic: true }),
    };
  }

  /** JSON a webhook receives. The signature header is computed over exactly this body. */
  private payload(ctx: NoticeCtx, rule: AlertRule | null, projectId: string, kind: NoticeKind) {
    return {
      type: `alert.${kind}`, createdAt: new Date().toISOString(), project: { id: projectId, name: ctx.project },
      alert: { id: rule?.id ?? null, name: ctx.rule.name, metric: ctx.rule.metric, eventName: ctx.rule.eventName ?? null, urlContains: ctx.rule.urlContains ?? null, environment: rule?.environment ?? null, condition: ctx.rule.condition, threshold: ctx.rule.threshold, window: ctx.rule.window },
      value: ctx.value, previous: ctx.previous, changePct: ctx.changePct, url: ctx.link,
    };
  }

  /**
   * Sends a fired / resolved notice to the channels of the rule (only to `retry.channels` on a retry), and records per channel when it last went out and
   * the last error. A channel that failed does not stop the others. What failed is kept on the rule and tried again at the next evaluations (at most
   * MAX_DELIVERY_ATTEMPTS in all), so a short outage does not lose the notice and a long one does not repeat it forever.
   */
  private async deliver(orgId: string, rule: AlertRule, kind: 'fired' | 'resolved', m: Measure & { changePct: number | null }, retry?: Pending): Promise<void> {
    const project = await this.prisma.project.findUnique({ where: { id: rule.projectId }, select: { name: true } });
    const ctx = this.ctxOf(rule, kind, m, project?.name ?? '', rule.projectId, orgId);
    const lang = await this.notifier.languageOf(rule.createdBy);
    const configured = channelsOf(rule);
    const wanted = retry ? configured.filter((c) => retry.channels.includes(c)) : configured;
    const emailDone = new Set(retry?.emailDone ?? []);
    const results = new Map<Channel, { ok: boolean; code?: string }>();
    let reached: string[] = [...emailDone];
    await Promise.all(wanted.map(async (c) => {
      try {
        if (c === 'email') {
          const r = await this.notifier.email(orgId, rule.emailUserIds, ctx, emailDone);
          reached = r.done;
          results.set(c, r.code ? { ok: false, code: r.code } : { ok: true });
        } else if (c === 'slack') {
          results.set(c, await this.notifier.slack(decrypt(rule.slackUrlEnc!), renderSlack(lang, ctx)).then(flat));
        } else {
          results.set(c, await this.notifier.webhook(decrypt(rule.webhookUrlEnc!), decrypt(rule.webhookSecretEnc!), `alert.${kind}`, this.payload(ctx, rule, rule.projectId, kind)).then(flat));
        }
      } catch (e) {
        this.log.warn(`alert ${rule.id}: ${c} failed: ${(e as Error).message}`);
        results.set(c, { ok: false, code: 'failed' });
      }
    }));
    const failed = [...results].filter(([, r]) => !r.ok).map(([c]) => c);
    const attempts = (retry?.attempts ?? 0) + 1;
    const now = new Date().toISOString();
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM alert_rules WHERE id = ${rule.id}::uuid FOR UPDATE`; // two writers of the same rule (a retry, a test) take turns
      const row = await tx.alertRule.findUnique({ where: { id: rule.id } });
      if (row?.rev !== rule.rev) return; // edited meanwhile: this notice belongs to a rule that no longer exists in that form
      const status = { ...((row.channelStatus ?? {}) as ChannelStatus) };
      for (const [c, r] of results) status[c] = r.ok ? { ...status[c], lastAttemptAt: now, lastSentAt: now, lastError: null } : { ...status[c], lastAttemptAt: now, lastError: r.code };
      const pending: Pending | null = failed.length && attempts < MAX_DELIVERY_ATTEMPTS
        ? { kind, value: m.value, previous: m.previous, changePct: m.changePct, at: retry?.at ?? now, channels: failed, emailDone: reached, attempts } : null;
      await tx.alertRule.update({ where: { id: rule.id }, data: { channelStatus: status as Prisma.InputJsonValue, pendingNotice: pending ? (pending as unknown as Prisma.InputJsonValue) : Prisma.DbNull }, select: { id: true } });
    });
  }

  // ---------- evaluation ----------

  /**
   * Reads one rule and moves its state: `unknown | ok` to `firing` sends the alert once, `firing` to `ok` sends "back to normal" once, anything else
   * sends nothing (no repeat while the breach lasts). A value that could not be read, or has nothing to be compared with, changes no state.
   * The state is moved with a conditional update (same revision, same state): when two evaluations meet, only the one that moved it sends.
   */
  async evaluate(orgId: string, ruleId: string, now = new Date()): Promise<{ transition: 'fired' | 'resolved' | null; error?: string }> {
    const rule = await this.prisma.withOrg(orgId, (tx) => tx.alertRule.findUnique({ where: { id: ruleId } }));
    if (!rule?.enabled) return { transition: null };
    await this.retryPending(orgId, rule);
    const def = definitionOf(rule);
    let m: Measure;
    try { m = await measure(this.analytics, orgId, rule.projectId, def, now); }
    catch (e) { return this.recordEvalError(orgId, rule, e, now); }
    const v = verdict(def.condition, def.threshold, m);
    const next = nextState(rule.state, v.breached);
    const moved = next !== rule.state;
    const kind = next === 'firing' ? 'fired' : 'resolved';
    const notify = moved && !(rule.state === 'unknown' && next === 'ok');
    // The notice is written down in the same update that moves the state: if the process stops before it is sent, the next evaluation sends it.
    const owed: Pending | null = notify ? {
      kind, value: m.value, previous: m.previous, changePct: v.changePct, at: now.toISOString(), emailDone: [], attempts: 0, channels: channelsOf(rule),
    } : null;
    const { count } = await this.prisma.withOrg(orgId, (tx) => tx.alertRule.updateMany({
      where: { id: ruleId, rev: rule.rev, state: rule.state },
      data: { state: next, ...(moved ? { stateSince: now } : {}), lastValue: m.value, lastPrevious: m.previous, lastEvaluatedAt: now, lastEvalError: null, ...(owed ? { pendingNotice: owed as unknown as Prisma.InputJsonValue } : {}) },
    }));
    if (!count || !notify) return { transition: null };
    // The row as it is now (state included), for the channels and the language.
    const fresh = await this.prisma.withOrg(orgId, (tx) => tx.alertRule.findUnique({ where: { id: ruleId } }));
    if (fresh?.rev === rule.rev) await this.deliver(orgId, fresh, kind, { ...m, changePct: v.changePct });
    return { transition: kind };
  }

  /** A notice some channel could not deliver is sent again, unless the opposite notice has overtaken it. */
  private async retryPending(orgId: string, rule: AlertRule): Promise<void> {
    const retry = rule.pendingNotice as Pending | null;
    if (!retry) return;
    if ((retry.kind === 'fired') === (rule.state === 'firing')) await this.deliver(orgId, rule, retry.kind, retry, retry);
    else await this.prisma.withOrg(orgId, (tx) => tx.alertRule.updateMany({ where: { id: rule.id, rev: rule.rev }, data: { pendingNotice: Prisma.DbNull } }));
  }

  /** A value that could not be read changes no state: the reason is kept on the rule. */
  private async recordEvalError(orgId: string, rule: AlertRule, e: unknown, now: Date): Promise<{ transition: null; error: string }> {
    const code = e instanceof MeasureError ? e.code : 'failed';
    if (code === 'failed') this.log.warn(`alert ${rule.id} not evaluated: ${(e as Error).message}`);
    await this.prisma.withOrg(orgId, (tx) => tx.alertRule.updateMany({ where: { id: rule.id, rev: rule.rev }, data: { lastEvalError: code, lastEvaluatedAt: now } }));
    return { transition: null, error: code };
  }

  /** One pass over the organizations that have enabled rules and still have the module: every rule whose turn has come is evaluated. */
  async tick(now = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await withAdvisoryLock('alerts.tick', async () => {
        const orgs = await this.prisma.organization.findMany({ where: { alertsEnabled: true, status: 'active', deletionRequestedAt: null }, select: { id: true } });
        const perOrg: { orgId: string; id: string }[][] = [];
        for (const { id: orgId } of orgs) {
          try {
            if (!(await this.gate.has(orgId, 'alerts'))) continue; // lost the module: no evaluation, no message; the rules stay as they are
            const rules = await this.prisma.withOrg(orgId, (tx) => tx.alertRule.findMany({
              orderBy: [{ lastEvaluatedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }], take: PER_ORG_PER_TICK,
              where: {
                enabled: true,
                OR: (['hour', 'day'] as const).map((w) => ({ window: w, OR: [{ lastEvaluatedAt: null }, { lastEvaluatedAt: { lte: new Date(now.getTime() - EVAL_EVERY_MS[w]) } }] })),
              },
              select: { id: true },
            }));
            perOrg.push(rules.map((r) => ({ orgId, id: r.id })));
          } catch (e) { this.log.error(`alerts of ${orgId} not listed: ${(e as Error).message}`); }
        }
        // One rule of each organization in turn, so a slow receiver in one organization delays the others by one rule, not by all of its rules.
        const due: { orgId: string; id: string }[] = [];
        for (let i = 0; perOrg.some((l) => i < l.length); i++) for (const l of perOrg) if (i < l.length) due.push(l[i]);
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(POOL, due.length) }, async () => {
          for (let d = due[next++]; d; d = due[next++]) {
            try { await this.evaluate(d.orgId, d.id, now); } catch (e) { this.log.error(`alert ${d.id} failed: ${(e as Error).message}`); }
          }
        }));
      });
    } catch (e) {
      this.log.error(`alerts tick failed: ${(e as Error).message}`);
    } finally { this.ticking = false; }
  }
}

const flat = (r: SendResult): { ok: boolean; code?: string } => (r.ok ? { ok: true } : { ok: false, code: r.code });

/** What a member reads when Slack or webhook address is refused, by the code `targetError` gave. */
const TARGET_ERROR_TEXT: Record<string, string> = {
  blocked_address: 'This address is not public: Slack and webhook addresses must be reachable on the internet',
  https_required: 'The address must start with https://',
};

/** The channels a rule sends to, in the order e-mail, Slack, webhook. */
const channelsOf = (rule: AlertRule): Channel[] => [
  ...(rule.emailUserIds.length ? ['email' as const] : []),
  ...(rule.slackUrlEnc ? ['slack' as const] : []),
  ...(rule.webhookUrlEnc ? ['webhook' as const] : []),
];

/** The definition stored on a rule, as the measure reads it. */
const definitionOf = (rule: AlertRule): Definition => ({
  metric: rule.metric as Definition['metric'], eventName: rule.eventName, urlContains: rule.urlContains, environment: rule.environment, funnel: rule.funnel,
  condition: rule.condition as Definition['condition'], threshold: rule.threshold, window: rule.window as AlertWindow,
});

/** Whether an edit changes what is measured (or switches the rule on or off): the state is then reset. */
function definitionChanged(def: Definition, cur: AlertRule): boolean {
  return def.metric !== cur.metric || def.eventName !== cur.eventName || def.urlContains !== cur.urlContains || def.environment !== cur.environment
    || JSON.stringify(def.funnel) !== JSON.stringify(cur.funnel) || def.condition !== cur.condition || def.threshold !== cur.threshold || def.window !== cur.window;
}

/** The new state after a reading: no verdict leaves it alone. */
function nextState(state: string, breached: boolean | null): string {
  if (breached === null) return state;
  return breached ? 'firing' : 'ok';
}

/** `undefined` = leave the address alone, `null` = remove it, else the address. */
const targetValue = (v: string | null | undefined): string | null | undefined => {
  if (v === undefined) return undefined;
  return v === null || !v.trim() ? null : v;
};

/** A field of an edit: absent keeps what the rule has, `null` clears it. */
const pick = <T>(sent: T | undefined, current: T): T => (sent === undefined ? current : sent);

/** Columns of the Slack and webhook addresses for an update; a removed webhook takes its secret along. */
function targetColumns(slack: string | null | undefined, webhook: string | null | undefined): Record<string, string | null> {
  const cols: Record<string, string | null> = {};
  if (slack !== undefined) Object.assign(cols, slack ? { slackUrlEnc: encrypt(slack), slackHint: hostHint(slack) } : { slackUrlEnc: null, slackHint: null });
  if (webhook) Object.assign(cols, { webhookUrlEnc: encrypt(webhook), webhookHint: hostHint(webhook) });
  else if (webhook === null) Object.assign(cols, { webhookUrlEnc: null, webhookHint: null, webhookSecretEnc: null });
  return cols;
}
