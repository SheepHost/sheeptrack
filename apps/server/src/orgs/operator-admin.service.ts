import { Injectable, NotFoundException } from '@nestjs/common';
import { config } from '../config.js';
import { PrismaService } from '../core/prisma.service.js';
import { usagePeriod } from '../core/usage.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { entitlementsOf } from '../billing/catalog.js';
import { estimateMrr, stripeDashboard, SUBSCRIPTION_STATUSES, type OrgListQuery } from './operator-stats.js';

const METRICS = ['events', 'replay_sessions', 'replay_bytes'] as const;
type Usage = Record<(typeof METRICS)[number], number>;
const noUsage = (): Usage => ({ events: 0, replay_sessions: 0, replay_bytes: 0 });

/** Read side of the operator dashboard (overview, organization list and sheet, journal) and the instance-wide operator journal. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class OperatorAdminService {
  constructor(private readonly prisma: PrismaService, private readonly entitlements: EntitlementsService) {}

  /** Appends to the operator journal (instance-wide; plans and billing belong to no organization). */
  log(operatorId: string, action: string, target?: string | null, metadata: Prisma.InputJsonValue = {}, organizationId?: string | null) {
    return this.prisma.operatorAudit.create({ data: { actor: `user:${operatorId}`, action, target: target ?? null, organizationId: organizationId ?? null, metadata } });
  }

  /** `before` is the id of the last entry of the previous page: a row id is exact, a timestamp read back through JS loses microseconds and can skip rows. */
  async audit(limit: number, before?: string, organizationId?: string) {
    const rows = await this.prisma.operatorAudit.findMany({
      where: organizationId ? { organizationId } : {},
      orderBy: [{ ts: 'desc' }, { id: 'desc' }], take: limit + 1,
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const ids = [...new Set(page.map((r) => r.actor.startsWith('user:') ? r.actor.slice(5) : '').filter((id) => UUID.test(id)))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } }) : [];
    const email = new Map(users.map((u) => [u.id, u.email]));
    return {
      items: page.map((r) => ({ ...r, actorEmail: email.get(r.actor.slice(5)) ?? null })),
      nextBefore: rows.length > limit ? page.at(-1)!.id : null,
    };
  }

  /** Usage of the month for every organization at once (SECURITY DEFINER function: org_usage is row-level protected). */
  private async usageByOrg(period: string): Promise<Map<string, Usage>> {
    const rows = await this.prisma.$queryRaw<{ organization_id: string; metric: string; value: bigint }[]>`SELECT organization_id, metric, value FROM operator_usage(${period})`;
    const out = new Map<string, Usage>();
    for (const r of rows) {
      if (!(METRICS as readonly string[]).includes(r.metric)) continue;
      const u = out.get(r.organization_id) ?? noUsage();
      u[r.metric as keyof Usage] = Number(r.value);
      out.set(r.organization_id, u);
    }
    return out;
  }

  async overview() {
    const period = usagePeriod();
    const [total, byStatus, deleting, plans, byPlan, bySub, payers, prices, settings, usage, audit] = await Promise.all([
      this.prisma.organization.count(),
      this.prisma.organization.groupBy({ by: ['status'], _count: { _all: true } }),
      this.prisma.organization.count({ where: { deletionScheduledAt: { not: null } } }),
      this.prisma.plan.findMany({ select: { id: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.organization.groupBy({ by: ['planId'], _count: { _all: true } }),
      this.prisma.organization.groupBy({ by: ['billingStatus'], _count: { _all: true } }),
      this.prisma.organization.findMany({
        where: { billingStatus: 'active', stripeSubscriptionId: { not: null } },
        select: { billingStatus: true, billingCurrency: true, stripeSubscriptionId: true, billingPlan: true, billingSeats: true, plan: { select: { stripePriceId: true, monthlyPriceCents: true } } },
      }),
      this.prisma.billingPrice.findMany({ orderBy: { createdAt: 'asc' } }),
      this.prisma.billingSettings.findUnique({ where: { id: 'default' } }),
      this.usageByOrg(period),
      this.audit(10),
    ]);
    const count = (s: string) => byStatus.find((r) => r.status === s)?._count._all ?? 0;
    const sub = (s: string) => bySub.find((r) => r.billingStatus === s)?._count._all ?? 0;
    const known: string[] = [...SUBSCRIPTION_STATUSES, 'none'];
    const totals = noUsage();
    for (const u of usage.values()) for (const m of METRICS) totals[m] += u[m];
    return {
      organizations: { total, active: count('active'), suspended: count('suspended'), deleting },
      plans: [
        ...plans.map((p) => ({ planId: p.id, name: p.name, organizations: byPlan.find((r) => r.planId === p.id)?._count._all ?? 0 })),
        { planId: null, name: null, organizations: byPlan.find((r) => r.planId === null)?._count._all ?? 0 },
      ],
      subscriptions: {
        ...Object.fromEntries(SUBSCRIPTION_STATUSES.map((s) => [s, sub(s)])),
        none: sub('none'),
        other: bySub.filter((r) => !known.includes(r.billingStatus)).reduce((n, r) => n + r._count._all, 0),
      },
      mrr: { ...estimateMrr(payers, prices, settings?.defaultCurrency ?? 'eur'), estimate: true },
      usage: { period, ...totals },
      audit: audit.items,
    };
  }

  async list(q: OrgListQuery) {
    const period = usagePeriod();
    const and: Prisma.OrganizationWhereInput[] = [];
    if (q.q) {
      // `id: { equals: undefined }` would match everything: the id clause exists only for a real uuid.
      // Prisma does not escape LIKE wildcards: "50%" or "a_b" must match those characters, not "anything".
      const text = q.q.replace(/[\\%_]/g, '\\$&');
      const or: Prisma.OrganizationWhereInput[] = [{ name: { contains: text, mode: 'insensitive' } }, { memberships: { some: { user: { email: { contains: text, mode: 'insensitive' } } } } }];
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q.q)) or.push({ id: q.q.toLowerCase() });
      and.push({ OR: or });
    }
    if (q.status === 'deleting') and.push({ deletionScheduledAt: { not: null } });
    else if (q.status) and.push({ status: q.status });
    if (q.planId) and.push({ planId: q.planId === 'none' ? null : q.planId });
    if (q.billingStatus) and.push({ billingStatus: q.billingStatus });
    const where: Prisma.OrganizationWhereInput = and.length ? { AND: and } : {};
    const dir = q.dir;
    const orderBy: Prisma.OrganizationOrderByWithRelationInput[] = [
      q.sort === 'members' ? { memberships: { _count: dir } } : q.sort === 'projects' ? { projects: { _count: dir } } : q.sort === 'plan' ? { plan: { name: dir } } : { [q.sort]: dir },
      { id: 'asc' },
    ];
    const [total, rows, usage] = await Promise.all([
      this.prisma.organization.count({ where }),
      this.prisma.organization.findMany({
        where, orderBy, skip: (q.page - 1) * q.pageSize, take: q.pageSize, omit: { aiApiKey: true },
        include: { plan: { select: { id: true, name: true, limits: true } }, _count: { select: { memberships: true, projects: true } } },
      }),
      this.usageByOrg(period),
    ]);
    const items = await Promise.all(rows.map(async (o) => ({
      id: o.id, name: o.name, status: o.status, plan: o.plan ? { id: o.plan.id, name: o.plan.name } : null,
      billingStatus: o.billingStatus, cancelAtPeriodEnd: o.cancelAtPeriodEnd, billingPlan: entitlementsOf(o).plan, seats: entitlementsOf(o).seats,
      modules: entitlementsOf(o).modules, members: o._count.memberships, projects: o._count.projects,
      usage: usage.get(o.id) ?? noUsage(), limits: await this.entitlements.limitsFor(o),
      createdAt: o.createdAt, deletionScheduledAt: o.deletionScheduledAt,
    })));
    return { items, total, page: q.page, pageSize: q.pageSize, period };
  }

  async detail(id: string) {
    const period = usagePeriod();
    const org = await this.prisma.organization.findUnique({
      where: { id }, omit: { aiApiKey: true },
      include: {
        plan: true, _count: { select: { projects: true } },
        memberships: { include: { user: { select: { id: true, email: true, name: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!org) throw new NotFoundException();
    const [usageRows, orgAudit, grant, journal] = await Promise.all([
      this.prisma.withOrg(id, (tx) => tx.orgUsage.findMany({ where: { period } })),
      this.prisma.withOrg(id, (tx) => tx.auditLog.findMany({ orderBy: { ts: 'desc' }, take: 20 })),
      this.prisma.supportAccessGrant.findFirst({ where: { organizationId: id, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'desc' }, select: { expiresAt: true } }),
      this.audit(20, undefined, id),
    ]);
    const usage = noUsage();
    for (const r of usageRows) if ((METRICS as readonly string[]).includes(r.metric)) usage[r.metric as keyof Usage] = Number(r.value);
    return {
      id: org.id, name: org.name, status: org.status, createdAt: org.createdAt,
      deletionRequestedAt: org.deletionRequestedAt, deletionScheduledAt: org.deletionScheduledAt,
      plan: org.plan ? { id: org.plan.id, name: org.plan.name } : null,
      billing: {
        status: org.billingStatus, currency: org.billingCurrency, currentPeriodEnd: org.currentPeriodEnd, cancelAtPeriodEnd: org.cancelAtPeriodEnd,
        billingPlan: entitlementsOf(org).plan, seats: entitlementsOf(org).seats, modules: entitlementsOf(org).modules, hasCustomer: !!org.stripeCustomerId, hasSubscription: !!org.stripeSubscriptionId,
        ...stripeDashboard(config.stripe?.secretKey, { customer: org.stripeCustomerId, subscription: org.stripeSubscriptionId }),
      },
      credits: { enabled: org.creditsEnabled, balance: Number(org.creditBalance) },
      projects: org._count.projects,
      members: org.memberships.map((m) => ({ userId: m.user.id, email: m.user.email, name: m.user.name, role: m.role })),
      usage, limits: await this.entitlements.limitsFor(org), period,
      supportGrant: grant ? { expiresAt: grant.expiresAt } : null,
      audit: orgAudit.map((a) => ({ id: a.id, actor: a.actor, action: a.action, target: a.target, metadata: a.metadata, ts: a.ts })),
      operatorJournal: journal.items,
    };
  }

  /** Where Stripe stands, without ever returning a key. */
  async billingStatus() {
    const cfg = config.stripe;
    const [prices, settings] = await Promise.all([
      this.prisma.billingPrice.findMany({ select: { active: true, unitAmount: true, currency: true, refreshedAt: true, removedAt: true } }),
      this.prisma.billingSettings.findUnique({ where: { id: 'default' } }),
    ]);
    return {
      multiTenant: config.tenancyMode === 'multi',
      hosted: this.entitlements.hosted,
      secretKey: !!cfg?.secretKey,
      webhookSecret: !!cfg?.webhookSecret,
      mode: stripeDashboard(cfg?.secretKey, {}).mode,
      apiBase: cfg && cfg.apiBase !== 'https://api.stripe.com' ? cfg.apiBase : null,
      prices: { total: prices.length, active: prices.filter((p) => p.active).length, unread: prices.filter((p) => p.unitAmount == null && !p.removedAt).length /* a removed price is never read again */, lastRefresh: prices.map((p) => p.refreshedAt).filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0] ?? null },
      defaultCurrency: settings?.defaultCurrency ?? 'eur',
    };
  }
}
