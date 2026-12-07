import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AnalyticsService } from '../analytics/analytics.service.js';
import type { ExperimentGoal } from '../analytics/sql/cohort.js';
import { QueryError, type PropFilter } from '../analytics/sql/common.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { snapshot, type FlagSnapshot } from '../flags/flags.service.js';
import { IngestService } from '../ingest/ingest.service.js';
import type { Principal } from '../core/tenant-context.js';
import type { CreateExperimentDto, GoalDto, StopExperimentDto, UpdateExperimentDto } from './dto.js';
import { analyze, type Arm, type ExperimentAnalysis } from './stats.js';

interface StoredGoal extends GoalDto { alpha?: number; mde?: number; hypothesis?: string; durationDays?: number }
type FlagLite = { id: string; key: string; environment: string; variants: unknown };

const variantKeys = (flag: { variants: unknown }): string[] =>
  Array.isArray(flag.variants) ? (flag.variants as { key: string }[]).map((v) => v.key) : [];

function storedGoal(g: GoalDto | undefined, f: { alpha?: number; mde?: number; hypothesis?: string; durationDays?: number }, prev?: StoredGoal): StoredGoal {
  return { ...(prev ?? {}), ...(g ?? {}), ...Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined)) } as StoredGoal;
}

@Injectable()
export class ExperimentsService {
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

  list(orgId: string, projectId: string) {
    return this.prisma.withOrg(orgId, (tx) => tx.experiment.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, include: { flag: { select: { id: true, key: true, environment: true } } } }));
  }

  get(orgId: string, projectId: string, id: string) { return this.load(orgId, projectId, id); }

  async create(orgId: string, projectId: string, d: CreateExperimentDto) {
    await this.checkFlag(orgId, projectId, d.flagId);
    return this.prisma.withOrg(orgId, (tx) => tx.experiment.create({
      data: { projectId, organizationId: orgId, flagId: d.flagId, name: d.name, goal: storedGoal(d.goal, d) as object },
    }));
  }

  async update(orgId: string, projectId: string, id: string, d: UpdateExperimentDto) {
    const e = await this.load(orgId, projectId, id);
    if (e.status !== 'draft') throw new ConflictException('Only a draft experiment can be edited');
    return this.prisma.withOrg(orgId, (tx) => tx.experiment.update({
      where: { id }, data: { name: d.name, goal: storedGoal(d.goal, d, e.goal as unknown as StoredGoal) as object },
    }));
  }

  async remove(orgId: string, projectId: string, id: string) {
    const e = await this.load(orgId, projectId, id);
    if (e.status === 'running') throw new ConflictException('Stop the experiment first');
    await this.prisma.withOrg(orgId, (tx) => tx.experiment.delete({ where: { id } }));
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
    if (e.status === 'stopped' && e.results) return { status: e.status, frozen: true, ...(e.results as object) };
    if (!e.flag || !e.startedAt) return { status: e.status, frozen: false, analysis: null, note: e.flag ? 'Not started' : 'Flag deleted' };
    return { status: e.status, frozen: false, ...(await this.compute(orgId, projectId, e)) };
  }

  private async compute(orgId: string, projectId: string, e: Awaited<ReturnType<ExperimentsService['load']>>) {
    const g = e.goal as unknown as StoredGoal;
    const flag = e.flag!;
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
    const analysis: ExperimentAnalysis = analyze(arms, { control: keys.includes('control') ? 'control' : keys[0], alpha: g.alpha, mde: g.mde, seed: seedOf(e.id) });
    return { flagKey: flag.key, from: e.startedAt, to, computedAt: new Date(), analysis };
  }

  /** Stops the experiment, freezes the results and (optionally) ships the winning variant on the flag. */
  async stop(orgId: string, projectId: string, id: string, d: StopExperimentDto, actor?: Principal) {
    const e = await this.load(orgId, projectId, id);
    if (e.status !== 'running') throw new ConflictException('Not running');
    const keys = e.flag ? variantKeys(e.flag) : [];
    if (d.winner && !keys.includes(d.winner)) throw new BadRequestException(`winner must be one of: ${keys.join(', ')}`);
    const endedAt = new Date();
    const frozen = await this.compute(orgId, projectId, { ...e, endedAt });
    const ship = !!d.winner && d.ship !== false && !!e.flag;
    const out = await this.prisma.withOrg(orgId, async (tx) => {
      // The experiment first, conditional on its status: a second concurrent stop waits here for the first to commit, then finds the
      // experiment stopped and says "Not running" (before, it got as far as the flag's version lock and failed with "the flag changed",
      // for an experiment that was in fact stopped). The throw rolls the transaction back, so the flag below is written once only.
      const { count: stopped } = await tx.experiment.updateMany({ where: { id, status: 'running' }, data: { status: 'stopped', endedAt, results: { ...frozen, winner: d.winner ?? null, shipped: ship } as unknown as object } });
      if (!stopped) throw new ConflictException('Not running');
      if (ship) {
        // Re-read the flag here: the analysis above can take seconds, and a rule edited meanwhile must not be overwritten with a stale copy.
        const flag = await tx.featureFlag.findUnique({ where: { id: e.flag!.id } });
        if (!flag) throw new ConflictException('The experiment flag was deleted');
        // The frozen results were computed on the variants read at the start. Shipping a winner chosen on those onto a flag whose
        // variants have changed since would publish something the results do not describe: refuse, nothing is stopped (rolled back).
        const now = variantKeys(flag);
        if ([...now].sort((a, b) => Number(a > b) - Number(a < b)).join('\u0000') !== [...keys].sort((a, b) => Number(a > b) - Number(a < b)).join('\u0000')) throw new ConflictException('The variants of the flag changed while the experiment was stopping, retry');
        const before = snapshot(flag);
        // Group-level rollout/variant overrides take precedence over the flag's: drop them, or a "50 %" group would stay at 50 %.
        const filters = before.filters.map((g) => { const { rollout_percent: _r, variant: _v, ...rest } = g as Record<string, unknown>; return rest; });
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
    return out;
  }
}

/** Stable Monte-Carlo seed per experiment: refreshing the page never changes the probabilities. */
function seedOf(id: string): number {
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}
