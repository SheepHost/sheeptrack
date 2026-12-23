import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { AnalyticsService } from '../analytics/analytics.service.js';
import type { ExperimentGoal } from '../analytics/sql/cohort.js';
import { QueryError, type PropFilter } from '../analytics/sql/common.js';
import type { RevenueSpec } from '../analytics/sql/revenue.js';
import { AuditService } from '../core/audit.service.js';
import { personalDataUse } from '../analytics/personal-data.js';
import { PERSONAL_DATA_DETAIL, refusePersonalData } from '../auth/personal-data.js';
import { PrismaService } from '../core/prisma.service.js';
import { snapshot, type FlagSnapshot } from '../flags/flags.service.js';
import { IngestService } from '../ingest/ingest.service.js';
import type { Principal } from '../core/tenant-context.js';
import type { CreateExperimentDto, EstimateExperimentDto, GoalDto, StopExperimentDto, UpdateExperimentDto } from './dto.js';
import { estimateSize, flagShare } from './estimate.js';
import { analyzeRevenue, type RevenueAnalysis } from './revenue-stats.js';
import { analyze, type Arm, type ExperimentAnalysis } from './stats.js';

/** `revenue`: the project's setting when the goal was chosen, with the currency compared. A later change of the setting does not move a test under way. */
interface StoredGoal extends GoalDto { revenue?: RevenueSpec & { currency: string }; alpha?: number; mde?: number; hypothesis?: string; durationDays?: number }
/** `results` of an experiment just stopped, until they are computed: what computing them later needs. Frozen results have an `analysis`. */
interface PendingResults { winner: string | null; shipped: boolean; variants: unknown }
type FlagLite = { id: string; key: string; environment: string; variants: unknown; rolloutPercent: number; filters: unknown };

/** History the estimate reads: recent enough to be today's traffic, long enough to hold several weeks. */
const ESTIMATE_DAYS = 30;

/** A property filter on a goal probes property values one guess at a time, as in an analysis: refused without view_personal_data. */
const refuseGoalFilters = (goal: GoalDto | undefined): void => {
  if (goal?.properties?.length || personalDataUse(goal)) refusePersonalData(PERSONAL_DATA_DETAIL.property_filter);
};

const variantKeys = (flag: { variants: unknown }): string[] =>
  Array.isArray(flag.variants) ? (flag.variants as { key: string }[]).map((v) => v.key) : [];

/**
 * The goal as stored. A new goal replaces the previous one as a whole: merging would keep the old goal's steps, event or properties
 * (a funnel turned into an event goal would still carry its steps). The settings next to it (alpha, mde, hypothesis, duration) are kept
 * unless the request sets them.
 */
function storedGoal(g: GoalDto | StoredGoal | undefined, f: { alpha?: number; mde?: number; hypothesis?: string; durationDays?: number }, prev?: StoredGoal): StoredGoal {
  const { alpha, mde, hypothesis, durationDays } = prev ?? {};
  const kept = Object.fromEntries(Object.entries({ alpha, mde, hypothesis, durationDays }).filter(([, v]) => v !== undefined));
  const base = g ? kept : (prev ?? {});
  // Only the four settings of `f`: it is the whole request body, and its name, flagId and goal do not belong in the stored goal.
  const set = { alpha: f.alpha, mde: f.mde, hypothesis: f.hypothesis, durationDays: f.durationDays };
  return { ...base, ...(g ?? {}), ...Object.fromEntries(Object.entries(set).filter(([, v]) => v !== undefined)) } as StoredGoal;
}

@Injectable()
export class ExperimentsService {
  private readonly log = new Logger('Experiments');
  constructor(private readonly prisma: PrismaService, private readonly analytics: AnalyticsService, private readonly audit: AuditService, private readonly ingest: IngestService) {}

  private async load(orgId: string, projectId: string, id: string) {
    const e = await this.prisma.withOrg(orgId, (tx) => tx.experiment.findFirst({ where: { id, projectId }, include: { flag: true } }));
    if (!e) throw new NotFoundException();
    return e;
  }

  private async checkFlag(orgId: string, projectId: string, flagId: string): Promise<FlagLite> {
    const flag = await this.prisma.withOrg(orgId, (tx) => tx.featureFlag.findFirst({ where: { id: flagId, projectId } }));
    if (!flag) throw new BadRequestException('Unknown flag');
    if (variantKeys(flag).length < 2) throw new BadRequestException('The flag must be multivariate (>= 2 variants)');
    return flag;
  }

  /** A revenue goal takes the event, the amount and the currency from the project's revenue setting; the other goals are stored as sent. */
  private async goalOf(projectId: string, g: GoalDto | undefined): Promise<GoalDto | StoredGoal | undefined> {
    if (g?.kind !== 'revenue') {
      if (g?.currency !== undefined) throw new BadRequestException('currency only applies to a revenue goal');
      return g;
    }
    const r = await this.analytics.revenueSetting(projectId);
    if (!r) throw new BadRequestException('Set up revenue in the project settings before choosing a revenue goal');
    if (r.currency && g.currency && g.currency !== r.currency) throw new BadRequestException(`The revenue of this project is in ${r.currency}`);
    const currency = r.currency ?? g.currency;
    if (!currency) throw new BadRequestException('currency is required: this project sells in several currencies, and an experiment compares one of them');
    return { kind: 'revenue', revenue: { ...r, currency }, ...(g.windowSeconds ? { windowSeconds: g.windowSeconds } : {}) };
  }

  list(orgId: string, projectId: string) {
    return this.prisma.withOrg(orgId, (tx) => tx.experiment.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, include: { flag: { select: { id: true, key: true, environment: true } } } }));
  }

  get(orgId: string, projectId: string, id: string) { return this.load(orgId, projectId, id); }

  /**
   * Is there enough traffic? The rate of the goal among the people seen over the last 30 days (in the flag's environment) stands for the
   * control's, and they stand for the traffic. A project younger than that is measured over the days it has.
   */
  async estimate(orgId: string, projectId: string, d: EstimateExperimentDto) {
    refuseGoalFilters(d.goal);
    if (d.goal.kind === 'revenue') throw new BadRequestException('Only an event or funnel goal can be estimated: a revenue goal needs the spread of the amounts, known once people are in the test');
    const flag = await this.checkFlag(orgId, projectId, d.flagId);
    const scope = await this.analytics.scope(projectId, orgId);
    const to = new Date(), from = new Date(to.getTime() - ESTIMATE_DAYS * 86_400_000);
    const g = d.goal;
    const bad = (err: unknown): never => { throw err instanceof QueryError ? new BadRequestException(err.message) : err; };
    const [reach, funnel] = await Promise.all([
      this.analytics.store.goalReach(scope, { from, to, environment: flag.environment, ...(g.kind === 'event' ? { event: g.event!, properties: g.properties as PropFilter[] | undefined } : {}) }).catch(bad),
      g.kind === 'funnel' ? this.analytics.store.funnel(scope, { filters: { from, to, environment: flag.environment }, steps: g.steps!, windowSeconds: g.windowSeconds ?? ESTIMATE_DAYS * 86_400 }).catch(bad) : null,
    ]);
    const converted = funnel ? funnel.groups[0]?.steps.at(-1)?.count ?? 0 : reach.converted;
    const measured = reach.people && converted ? Math.min(1, converted / reach.people) : null;
    const days = reach.firstAt ? Math.min(ESTIMATE_DAYS, Math.max(1, Math.ceil((to.getTime() - reach.firstAt.getTime()) / 86_400_000))) : 0;
    const { share, targeted } = flagShare(flag);
    const size = estimateSize({ baseline: d.baseline ?? measured, mde: d.mde ?? 0.1, alpha: d.alpha ?? 0.05, variants: flag.variants as { key: string; weight: number }[], share, people: reach.people, days });
    return { measured, baseline: d.baseline ?? measured, people: reach.people, days, share, targeted, ...size };
  }

  async create(orgId: string, projectId: string, d: CreateExperimentDto, actor?: Principal) {
    refuseGoalFilters(d.goal);
    await this.checkFlag(orgId, projectId, d.flagId);
    const goal = await this.goalOf(projectId, d.goal);
    const created = await this.prisma.withOrg(orgId, (tx) => tx.experiment.create({
      data: { projectId, organizationId: orgId, flagId: d.flagId, name: d.name, goal: storedGoal(goal, d) as object },
    }));
    await this.audit.log(orgId, actor, 'experiment.create', created.id, { name: created.name, flagId: d.flagId });
    return created;
  }

  async update(orgId: string, projectId: string, id: string, d: UpdateExperimentDto, actor?: Principal) {
    refuseGoalFilters(d.goal);
    const e = await this.load(orgId, projectId, id);
    if (e.status !== 'draft') throw new ConflictException('Only a draft experiment can be edited');
    const goal = await this.goalOf(projectId, d.goal);
    // Conditional on the status: a start that lands between the read above and this write must not have its goal edited under it.
    const updated = await this.prisma.withOrg(orgId, async (tx) => {
      const { count } = await tx.experiment.updateMany({
        where: { id, status: 'draft' }, data: { name: d.name, goal: storedGoal(goal, d, e.goal as unknown as StoredGoal) as object },
      });
      if (!count) throw new ConflictException('Only a draft experiment can be edited');
      return tx.experiment.findUniqueOrThrow({ where: { id } });
    });
    await this.audit.log(orgId, actor, 'experiment.update', id, { name: updated.name });
    return updated;
  }

  async remove(orgId: string, projectId: string, id: string, actor?: Principal) {
    const e = await this.load(orgId, projectId, id);
    // A running experiment whose flag is gone has nothing left to stop (no variants to ship, no exposures to read): it can be deleted.
    if (e.status === 'running' && e.flag) throw new ConflictException('Stop the experiment first');
    await this.prisma.withOrg(orgId, (tx) => tx.experiment.delete({ where: { id } }));
    await this.audit.log(orgId, actor, 'experiment.delete', id, { name: e.name, status: e.status });
  }

  async start(orgId: string, projectId: string, id: string, actor?: Principal) {
    const e = await this.load(orgId, projectId, id);
    if (e.status !== 'draft') throw new ConflictException('Already started');
    if (!e.flagId) throw new BadRequestException('The experiment flag was deleted');
    await this.checkFlag(orgId, projectId, e.flagId);
    // Conditional on the status: two quick clicks must not rewrite startedAt (exposures in between would drop out of the analysis).
    const r = await this.prisma.withOrg(orgId, async (tx) => {
      const { count } = await tx.experiment.updateMany({ where: { id, status: 'draft' }, data: { status: 'running', startedAt: new Date() } });
      if (!count) throw new ConflictException('Already started');
      return tx.experiment.findUniqueOrThrow({ where: { id } });
    });
    await this.audit.log(orgId, actor, 'experiment.start', id);
    return r;
  }

  /** Per-variant results: live while running, frozen once stopped. */
  async results(orgId: string, projectId: string, id: string): Promise<{ status: string; frozen: boolean } & Record<string, unknown>> {
    const e = await this.load(orgId, projectId, id);
    if (e.status === 'stopped' && e.results) {
      const frozen = 'analysis' in (e.results as object) ? e.results : (await this.freeze(orgId, projectId, e)).results;
      return { status: e.status, frozen: true, ...(frozen as object) };
    }
    if (!e.flag || !e.startedAt) return { status: e.status, frozen: false, analysis: null, note: e.flag ? 'Not started' : 'Flag deleted' };
    return { status: e.status, frozen: false, ...(await this.compute(orgId, projectId, e)) };
  }

  /** Computes and stores the results of a stopped experiment, on the variants its flag had when it was stopped (a shipped winner changes them). */
  private async freeze(orgId: string, projectId: string, e: Awaited<ReturnType<ExperimentsService['load']>>) {
    const { variants, ...kept } = e.results as unknown as PendingResults;
    const computed = await this.compute(orgId, projectId, e.flag ? { ...e, flag: { ...e.flag, variants: variants as typeof e.flag.variants } } : e);
    return this.prisma.withOrg(orgId, (tx) => tx.experiment.update({ where: { id: e.id }, data: { results: { ...computed, ...kept } as unknown as object } }));
  }

  private async compute(orgId: string, projectId: string, e: Awaited<ReturnType<ExperimentsService['load']>>) {
    const g = e.goal as unknown as StoredGoal;
    const flag = e.flag;
    // The flag was deleted while the experiment ran: its exposures cannot be attributed to variants any more.
    if (!flag) return { flagKey: null, from: e.startedAt, to: e.endedAt ?? new Date(), computedAt: new Date(), analysis: null, note: 'Flag deleted' };
    if (g.kind === 'revenue') return this.computeRevenue(orgId, projectId, e, flag);
    const goal: ExperimentGoal = g.kind === 'event'
      ? { kind: 'event', event: g.event!, properties: g.properties as PropFilter[] | undefined }
      : { kind: 'funnel', steps: g.steps! };
    const scope = await this.analytics.scope(projectId, orgId);
    const to = e.endedAt ?? new Date();
    const outcomes = await this.analytics.store.exposureOutcomes(scope, {
      flagKey: flag.key, from: e.startedAt!, to, goal, windowSeconds: g.windowSeconds, environment: flag.environment, // dev exposures never mix into prod results
    }).catch((err: unknown) => { throw err instanceof QueryError ? new BadRequestException(err.message) : err; }); // a stored goal that cannot be evaluated is not a server fault
    const keys = variantKeys(flag);
    const arms: Arm[] = keys.map((k) => outcomes.find((o) => o.variant === k) ?? { variant: k, exposed: 0, converted: 0 });
    const analysis: ExperimentAnalysis = analyze(arms, { control: keys.includes('control') ? 'control' : keys[0], alpha: g.alpha, mde: g.mde, seed: seedOf(e.id), weights: Array.isArray(flag.variants) ? (flag.variants as { key: string; weight: number }[]) : undefined });
    return { flagKey: flag.key, from: e.startedAt, to, computedAt: new Date(), analysis };
  }

  /** Same exposures, compared on the revenue per exposed person. `analysis` (conversion rates) is null: the figures are in `revenue`. */
  private async computeRevenue(orgId: string, projectId: string, e: Awaited<ReturnType<ExperimentsService['load']>>, flag: NonNullable<typeof e.flag>) {
    const g = e.goal as unknown as StoredGoal, r = g.revenue!;
    const to = e.endedAt ?? new Date();
    const out = await this.analytics.store.exposureRevenue(await this.analytics.scope(projectId, orgId), {
      flagKey: flag.key, from: e.startedAt!, to, windowSeconds: g.windowSeconds, environment: flag.environment,
    }, r);
    const keys = variantKeys(flag);
    const revenue: RevenueAnalysis = analyzeRevenue(
      keys.map((k) => out.variants.find((v) => v.variant === k) ?? { variant: k, exposed: 0, buyers: 0, revenue: 0, mean: 0, variance: 0 }),
      {
        currency: r.currency, control: keys.includes('control') ? 'control' : keys[0], alpha: g.alpha, mde: g.mde, otherCurrencies: out.otherCurrencies,
        weights: Array.isArray(flag.variants) ? (flag.variants as { key: string; weight: number }[]) : undefined,
      });
    return { flagKey: flag.key, from: e.startedAt, to, computedAt: new Date(), analysis: null, revenue };
  }

  /**
   * Stops the experiment, (optionally) ships the winning variant on the flag, then freezes the results. In that order: results that
   * cannot be computed (a query that is too long, a busy analytics engine) must not keep an experiment running. They are then computed
   * the next time they are read.
   */
  async stop(orgId: string, projectId: string, id: string, d: StopExperimentDto, actor?: Principal) {
    const e = await this.load(orgId, projectId, id);
    if (e.status !== 'running') throw new ConflictException('Not running');
    const keys = e.flag ? variantKeys(e.flag) : [];
    if (d.winner && !e.flag) throw new BadRequestException('The experiment flag was deleted: there is no variant to ship');
    if (d.winner && !keys.includes(d.winner)) throw new BadRequestException(`winner must be one of: ${keys.join(', ')}`);
    const endedAt = new Date();
    const ship = !!d.winner && d.ship !== false && !!e.flag;
    const pending: PendingResults = { winner: d.winner ?? null, shipped: ship, variants: e.flag?.variants ?? null };
    const out = await this.prisma.withOrg(orgId, async (tx) => {
      // The experiment first, conditional on its status: a second concurrent stop waits here for the first to commit, then finds the
      // experiment stopped and says "Not running" (before, it got as far as the flag's version lock and failed with "the flag changed",
      // for an experiment that was in fact stopped). The throw rolls the transaction back, so the flag below is written once only.
      const { count: stopped } = await tx.experiment.updateMany({ where: { id, status: 'running' }, data: { status: 'stopped', endedAt, results: pending as unknown as object } });
      if (!stopped) throw new ConflictException('Not running');
      if (ship) {
        // Re-read the flag here: a rule edited since the read above must not be overwritten with a stale copy.
        const flag = await tx.featureFlag.findUnique({ where: { id: e.flag!.id } });
        if (!flag) throw new ConflictException('The experiment flag was deleted');
        // The results are those of the variants read at the start. Shipping a winner chosen on those onto a flag whose
        // variants have changed since would publish something the results do not describe: refuse, nothing is stopped (rolled back).
        const now = variantKeys(flag);
        if ([...now].sort((a, b) => Number(a > b) - Number(a < b)).join('\u0000') !== [...keys].sort((a, b) => Number(a > b) - Number(a < b)).join('\u0000')) throw new ConflictException('The variants of the flag changed while the experiment was stopping, retry');
        const before = snapshot(flag);
        // Group-level rollout/variant overrides take precedence over the flag's: drop them, or a "50 %" group would stay at 50 %.
        // A group at 0 % is an exclusion (people kept out of the flag on purpose): it keeps its 0 %, or shipping would switch the feature on for them.
        const filters = before.filters.map((g) => {
          const group = g as Record<string, unknown>;
          if (group.rollout_percent === 0) return group;
          const { rollout_percent: _r, variant: _v, ...rest } = group;
          return rest;
        });
        const after: FlagSnapshot = { ...before, active: true, rolloutPercent: 100, filters, variants: now.map((k) => ({ key: k, weight: k === d.winner ? 100 : 0 })) };
        // Optimistic lock on the flag version, as FlagsService.mutate does.
        const { count } = await tx.featureFlag.updateMany({
          where: { id: flag.id, version: flag.version },
          data: { active: true, rolloutPercent: 100, filters: filters as object[], variants: after.variants as object[], version: { increment: 1 }, updatedBy: actor?.kind === 'user' ? actor.id : null },
        });
        if (!count) throw new ConflictException('The flag changed while the experiment was stopping, retry');
        await tx.featureFlagHistory.create({
          data: { flagId: flag.id, organizationId: orgId, version: flag.version + 1, changedBy: actor?.kind === 'user' ? actor.id : null, before: before as object, after: after as object },
        });
      }
      return tx.experiment.findUniqueOrThrow({ where: { id } });
    });
    if (ship) this.ingest.invalidate(projectId); // SDKs get the shipped variant at once
    await this.audit.log(orgId, actor, 'experiment.stop', id, { winner: d.winner ?? null, shipped: ship });
    return this.freeze(orgId, projectId, { ...e, status: 'stopped', endedAt, results: out.results }).catch((err: unknown) => {
      this.log.warn(`Results of experiment ${id} not computed at stop, left for the next read: ${(err as Error).message}`);
      return out;
    });
  }
}

/** Stable Monte-Carlo seed per experiment: refreshing the page never changes the probabilities. */
function seedOf(id: string): number {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
