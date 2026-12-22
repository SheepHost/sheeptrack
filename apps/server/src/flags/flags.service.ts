import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { evaluateFlag, type FlagDefinition } from '@sheeptrack/protocol';
import { Prisma, type FeatureFlag } from '../generated/prisma/client.js';
import { ROLE_RANK } from '../auth/decorators.js';
import { AuditService, actorOf } from '../core/audit.service.js';
import { runLocked } from '../core/lock.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { Principal, TenantStore } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { IngestService } from '../ingest/ingest.service.js';
import { UUID_RE } from '../auth/auth.guard.js';
import { cohortIds, flagProps, isServerOnly, resolveCohorts } from '../ingest/ingest.lib.js';
import { CohortsService } from '../cohorts/cohorts.service.js';
import type { CreateFlagDto, EvaluateFlagDto, ListFlagsQuery, UpdateFlagDto } from './dto.js';
import { MAX_FLAGS_PER_PROJECT, effectiveActive, toFlagDefinition, validateRules } from './flags.lib.js';

/** Longest chain of `dependsOn` from a flag up to its root: evaluation walks it, and the check stops there. */
export const MAX_DEPENDENCY_CHAIN = 20;
/** What feature_flag_history stores in before / after (JSON-safe: dates as ISO strings). */
export interface FlagSnapshot {
  name: string;
  description: string;
  active: boolean;
  filters: unknown[];
  rolloutPercent: number;
  variants: unknown[] | null;
  payloads: Record<string, unknown> | null;
  serverOnly: boolean;
  scheduleOn: string | null;
  scheduleOff: string | null;
  dependsOn: string | null;
}

/** JSON text with object keys sorted: Postgres jsonb stores keys in its own order, so the same rules can read back in a different key order than they were sent. */
export function canonicalJson(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => Number(a > b) - Number(a < b)))
    : x));
}

export const snapshot = (f: FeatureFlag): FlagSnapshot => ({
  name: f.name, description: f.description, active: f.active, filters: (f.filters as unknown[]) ?? [], rolloutPercent: f.rolloutPercent,
  variants: (f.variants as unknown[] | null) ?? null, payloads: (f.payloads as Record<string, unknown> | null) ?? null, serverOnly: f.serverOnly,
  scheduleOn: f.scheduleOn?.toISOString() ?? null, scheduleOff: f.scheduleOff?.toISOString() ?? null, dependsOn: f.dependsOn,
});

/** Flags per page of the list (also its maximum `limit`). */
export const FLAGS_PAGE = 500;

/**
 * Where a page of the list ended: (key, environment), the sort order of the list. Opaque to clients (base64url of a JSON pair) and
 * keyset-based on purpose: it names a position, not a row, so it stays valid when the flag it came from is deleted between two pages.
 */
export const encodeFlagCursor = (f: { key: string; environment: string }): string => Buffer.from(JSON.stringify([f.key, f.environment])).toString('base64url');
export function decodeFlagCursor(cursor: string): { key: string; environment: 'prod' | 'dev' } {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && v[0].length >= 1 && v[0].length <= 100 && (v[1] === 'prod' || v[1] === 'dev')) {
      const out = { key: v[0], environment: v[1] as 'prod' | 'dev' };
      if (encodeFlagCursor(out) === cursor) return out; // canonical form only: no padding, no stray characters that the decoder would skip
    }
  } catch { /* falls through */ }
  throw new BadRequestException('Invalid cursor: pass the X-Next-Cursor value of the previous page as is');
}

/**
 * The flags preview (POST .../evaluate) answers "is this person in this flag?" like the SDK endpoint does, so it gets the same
 * per-distinct-id bucket as IngestService.flagsThrottle (1 per second, burst 10): without it an API key could probe the membership of a
 * person in a cohort faster than the public endpoint allows. Its own bucket (IngestService keeps its limiter private), same numbers.
 */
const PREVIEW_DID_RPS = 1;
const PREVIEW_DID_BURST = 10;

const json = (v: unknown) => (v === null || v === undefined ? Prisma.DbNull : (v as Prisma.InputJsonValue));
const iso = (v: string | null | undefined) => (v ? new Date(v) : null);
const userId = (p?: Principal) => (p?.kind === 'user' ? p.id : null);

/** serverOnly is never set by hand: cohorts, id lists and e-mails keep the flag off the SDKs (SEC-16). */
const withServerOnly = (s: Omit<FlagSnapshot, 'serverOnly'>): FlagSnapshot => ({
  ...s,
  scheduleOn: s.scheduleOn ? new Date(s.scheduleOn).toISOString() : null,
  scheduleOff: s.scheduleOff ? new Date(s.scheduleOff).toISOString() : null,
  serverOnly: isServerOnly({ key: '', active: true, rollout_percent: 0, groups: s.filters as FlagDefinition['groups'] }),
});

@Injectable()
export class FlagsService {
  private readonly log = new Logger('FlagsService');
  private readonly previewLimiter = new RateLimiter();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly ingest: IngestService,
    private readonly cohorts: CohortsService,
  ) {}

  /** FR-FLG-09: production flags are changed by owners and administrators only. */
  private assertCanWrite(role: TenantStore['role'], env: string) {
    if (env === 'prod' && (!role || ROLE_RANK[role] < ROLE_RANK.admin)) throw new ForbiddenException('Only owners and administrators can modify production flags');
  }

  /**
   * Flags of the project by (key, environment), `limit` at a time (default and maximum: FLAGS_PAGE). A full page that is not
   * the last one carries `nextCursor`: pass it back as `cursor` for the next page (null on the last page). The cursor is a position
   * (see encodeFlagCursor), so deleting a flag between two pages loses nothing; a cursor that is not one is a 400.
   */
  async list(projectId: string, q: ListFlagsQuery) {
    const limit = Math.min(q.limit ?? FLAGS_PAGE, FLAGS_PAGE);
    const after = q.cursor ? decodeFlagCursor(q.cursor) : null;
    const rows = await this.prisma.tenant((tx) => tx.featureFlag.findMany({
      where: {
        projectId,
        ...(q.environment ? { environment: q.environment } : {}),
        ...(q.active ? { active: q.active === 'true' } : {}),
        ...(q.q ? { OR: [{ key: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }] } : {}),
        ...(q.updatedAfter || q.updatedBefore ? { updatedAt: { ...(q.updatedAfter ? { gte: new Date(q.updatedAfter) } : {}), ...(q.updatedBefore ? { lte: new Date(q.updatedBefore) } : {}) } } : {}),
        ...(after ? { AND: [{ OR: [{ key: { gt: after.key } }, { key: after.key, environment: { gt: after.environment } }] }] } : {}),
      },
      orderBy: [{ key: 'asc' }, { environment: 'asc' }], take: limit + 1,
    }));
    const page = rows.slice(0, limit);
    const eff = await this.effectiveByEnv(projectId);
    return { items: page.map((r) => this.withEffective(r, eff)), nextCursor: rows.length > limit ? encodeFlagCursor(page[limit - 1]) : null };
  }

  async get(projectId: string, flagId: string) {
    return this.present(projectId, await this.find(projectId, flagId));
  }

  private async find(projectId: string, flagId: string, tx?: Tx): Promise<FeatureFlag> {
    const run = (t: Tx) => t.featureFlag.findFirst({ where: { id: flagId, projectId } });
    const row = await (tx ? run(tx) : this.prisma.tenant(run));
    if (!row) throw new NotFoundException('Flag not found');
    return row;
  }

  /** Value actually served once dependencies are applied, per environment then key: one query for the whole project. */
  private async effectiveByEnv(projectId: string, environment?: string) {
    const all = await this.prisma.tenant((tx) => tx.featureFlag.findMany({ where: { projectId, ...(environment ? { environment } : {}) }, select: { key: true, active: true, dependsOn: true, environment: true } }));
    return new Map([...new Set(all.map((f) => f.environment))].map((env) => [env, effectiveActive(all.filter((f) => f.environment === env))]));
  }

  private withEffective(row: FeatureFlag, eff: Map<string, Map<string, boolean>>) {
    return { ...row, effectiveActive: eff.get(row.environment)?.get(row.key) ?? row.active };
  }

  /** Row + the value actually served once dependencies are applied. */
  private async present(projectId: string, row: FeatureFlag) {
    return this.withEffective(row, await this.effectiveByEnv(projectId, row.environment));
  }

  async create(t: TenantStore, projectId: string, dto: CreateFlagDto) {
    const env = dto.environment ?? 'prod';
    this.assertCanWrite(t.role, env);
    const next = withServerOnly({
      name: dto.name ?? '', description: dto.description ?? '', active: dto.active ?? false, filters: dto.filters ?? [], rolloutPercent: dto.rolloutPercent ?? 0,
      variants: dto.variants ?? null, payloads: dto.payloads ?? null, scheduleOn: dto.scheduleOn ?? null, scheduleOff: dto.scheduleOff ?? null, dependsOn: dto.dependsOn ?? null,
    });
    this.validate(next, dto.key);
    const row = await this.prisma.tenant(async (tx) => {
      if (await tx.featureFlag.findUnique({ where: { projectId_key_environment: { projectId, key: dto.key, environment: env } }, select: { id: true } })) {
        throw new ConflictException(`Flag "${dto.key}" already exists in ${env}`);
      }
      if (await tx.featureFlag.count({ where: { projectId } }) >= MAX_FLAGS_PER_PROJECT) throw new BadRequestException(`A project holds at most ${MAX_FLAGS_PER_PROJECT} flags`);
      await this.checkDependency(tx, projectId, env, dto.key, next.dependsOn);
      const created = await tx.featureFlag.create({
        data: { projectId, organizationId: t.orgId!, key: dto.key, environment: env, ...this.data(next), updatedBy: userId(t.principal) },
      });
      await tx.featureFlagHistory.create({ data: { flagId: created.id, organizationId: t.orgId!, version: created.version, changedBy: userId(t.principal), before: Prisma.DbNull, after: next as unknown as Prisma.InputJsonValue } });
      return created;
    });
    this.ingest.invalidate(projectId);
    await this.audit.log(t.orgId!, t.principal, 'flag.create', row.id, { key: row.key, environment: env });
    return this.present(projectId, row);
  }

  async update(t: TenantStore, projectId: string, flagId: string, dto: UpdateFlagDto, action = 'flag.update') {
    return this.mutate(t, projectId, flagId, action, (cur) => ({
      name: dto.name ?? cur.name, description: dto.description ?? cur.description, active: dto.active ?? cur.active, filters: dto.filters ?? cur.filters,
      rolloutPercent: dto.rolloutPercent ?? cur.rolloutPercent, variants: dto.variants !== undefined ? dto.variants : cur.variants,
      payloads: dto.payloads !== undefined ? dto.payloads : cur.payloads, scheduleOn: dto.scheduleOn !== undefined ? dto.scheduleOn : cur.scheduleOn,
      scheduleOff: dto.scheduleOff !== undefined ? dto.scheduleOff : cur.scheduleOff, dependsOn: dto.dependsOn !== undefined ? dto.dependsOn : cur.dependsOn,
    }), {}, dto.expectedVersion);
  }

  toggle(t: TenantStore, projectId: string, flagId: string, active?: boolean) {
    return this.mutate(t, projectId, flagId, 'flag.toggle', (cur) => ({ ...cur, active: active ?? !cur.active }));
  }

  /** Restores the "after" state of a history version as a new version (history is never rewritten). */
  async rollback(t: TenantStore, projectId: string, flagId: string, version: number) {
    const target = await this.prisma.tenant((tx) => tx.featureFlagHistory.findFirst({ where: { flagId, version, flag: { projectId } } }));
    if (!target?.after) throw new NotFoundException(`No history version ${version}`);
    const a = target.after as unknown as Partial<FlagSnapshot>; // older versions (experiment "ship") stored only some fields
    const future = (d: string | null) => (d && new Date(d) > new Date() ? d : null); // a past date would fire again at once
    return this.mutate(t, projectId, flagId, 'flag.rollback', (cur) => {
      const m = { ...cur, ...a };
      return { ...m, scheduleOn: future(m.scheduleOn), scheduleOff: future(m.scheduleOff) };
    }, { restoredVersion: version });
  }

  private async mutate(t: TenantStore, projectId: string, flagId: string, action: string, next: (cur: FlagSnapshot) => Omit<FlagSnapshot, 'serverOnly'>, extra: Record<string, unknown> = {}, expectedVersion?: number) {
    const { row, changed } = await this.prisma.tenant(async (tx) => {
      const cur = await this.find(projectId, flagId, tx);
      this.assertCanWrite(t.role, cur.environment);
      if (expectedVersion !== undefined && expectedVersion !== cur.version) throw new ConflictException('The flag was modified concurrently, reload it');
      const before = snapshot(cur);
      const after = withServerOnly(next(before));
      this.validate(after, cur.key);
      if (canonicalJson(before) === canonicalJson(after)) return { row: cur, changed: false };
      await this.checkDependency(tx, projectId, cur.environment, cur.key, after.dependsOn);
      const { count } = await tx.featureFlag.updateMany({ where: { id: cur.id, version: cur.version }, data: { ...this.data(after), version: cur.version + 1, updatedBy: userId(t.principal) } });
      if (!count) throw new ConflictException('The flag was modified concurrently, reload it');
      const updated = await this.find(projectId, flagId, tx);
      await tx.featureFlagHistory.create({ data: {
        flagId: cur.id, organizationId: t.orgId!, version: updated.version, changedBy: userId(t.principal),
        before: before as unknown as Prisma.InputJsonValue, after: after as unknown as Prisma.InputJsonValue,
      } });
      return { row: updated, changed: true };
    });
    if (changed) {
      this.ingest.invalidate(projectId); // NFR-15: definitions endpoint serves the new rules at once
      await this.audit.log(t.orgId!, t.principal, action, row.id, { key: row.key, environment: row.environment, version: row.version, ...extra });
    }
    return this.present(projectId, row);
  }

  async remove(t: TenantStore, projectId: string, flagId: string) {
    const row = await this.prisma.tenant(async (tx) => {
      const cur = await this.find(projectId, flagId, tx);
      this.assertCanWrite(t.role, cur.environment);
      // Flags depend on each other by key only (no foreign key), and an experiment keeps its flag by id: deleting a flag that is still
      // referenced would silently switch off its dependents and leave a running experiment without a flag. Both are listed in the 409.
      const [dependents, experiments] = await Promise.all([
        tx.featureFlag.findMany({ where: { projectId, environment: cur.environment, dependsOn: cur.key }, select: { id: true, key: true }, orderBy: { key: 'asc' }, take: 50 }),
        tx.experiment.findMany({ where: { projectId, flagId: cur.id, status: 'running' }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' }, take: 50 }),
      ]);
      if (dependents.length || experiments.length) {
        const parts = [
          dependents.length ? `flags that depend on it: ${dependents.map((d) => d.key).join(', ')}` : '',
          experiments.length ? `running experiments: ${experiments.map((e) => e.name).join(', ')}` : '',
        ].filter(Boolean);
        throw new ConflictException({
          statusCode: 409, error: 'Conflict', code: 'flag_in_use',
          message: `Flag "${cur.key}" is still in use (${parts.join('; ')}). Remove those dependencies first.`,
          dependentFlags: dependents, runningExperiments: experiments,
        });
      }
      await tx.featureFlag.delete({ where: { id: cur.id } });
      return cur;
    });
    this.ingest.invalidate(projectId);
    await this.audit.log(t.orgId!, t.principal, 'flag.delete', row.id, { key: row.key, environment: row.environment, before: snapshot(row) as unknown as Prisma.InputJsonValue });
  }

  async history(projectId: string, flagId: string) {
    await this.find(projectId, flagId);
    return this.prisma.tenant((tx) => tx.featureFlagHistory.findMany({ where: { flagId }, orderBy: { version: 'desc' }, take: 200 }));
  }

  /**
   * Admin preview: what would this user get? Same inputs as POST /i/v1/flags (IngestService.evaluateFlags), through the same
   * functions: the person's stored traits and cohorts (one flagContext lookup), the typed properties without ids or e-mail
   * (flagProps). The country comes from GeoIP for an SDK; here it is the one typed in the properties (the only caller of flagProps that trusts it). A failing lookup is an
   * error, not "not a member": the preview must not show a result the SDK would not get.
   */
  async evaluate(t: TenantStore, projectId: string, flagId: string, dto: EvaluateFlagDto) {
    const wait = this.previewLimiter.take(`did:${projectId}:${dto.distinctId}`, PREVIEW_DID_RPS, PREVIEW_DID_BURST);
    if (wait) throw new TooManyRequestsException(wait, `Too many previews for this distinct id: retry in ${wait} s`);
    const row = await this.find(projectId, flagId);
    const def: FlagDefinition = { ...toFlagDefinition(row), active: (await this.present(projectId, row)).effectiveActive };
    const ids = cohortIds([def]).filter((id) => UUID_RE.test(id));
    const { traits, memberOf } = await this.cohorts.flagContext(t.orgId!, projectId, dto.distinctId, ids);
    const r = resolveCohorts(def, memberOf);
    return evaluateFlag(r.flag, dto.distinctId, { ...flagProps(dto.properties, traits, dto.distinctId, undefined, true), ...r.props });
  }

  // ---------- FR-FLG-13: scheduled activation, once a minute ----------
  @Cron(CronExpression.EVERY_MINUTE)
  runSchedules() {
    return runLocked(this.log, 'flag_schedules', async () => {
      const due = await this.prisma.$queryRaw<{ organization_id: string; flag_id: string }[]>`SELECT organization_id, flag_id FROM due_flag_schedules()`;
      for (const d of due) await this.applySchedule(d.organization_id, d.flag_id).catch((e) => this.log.error(`schedule ${d.flag_id}: ${(e as Error).message}`));
    });
  }

  /** Applies due dates (the later one wins when both are due) and clears them. Public for tests. */
  async applySchedule(orgId: string, flagId: string, now = new Date()) {
    const projectId = await this.prisma.withOrg(orgId, async (tx) => {
      const cur = await tx.featureFlag.findUnique({ where: { id: flagId } });
      if (!cur) return null;
      const on = cur.scheduleOn && cur.scheduleOn <= now ? cur.scheduleOn : null;
      const off = cur.scheduleOff && cur.scheduleOff <= now ? cur.scheduleOff : null;
      if (!on && !off) return null;
      const active = on && off ? on > off : !!on;
      const before = snapshot(cur);
      const after: FlagSnapshot = { ...before, active, scheduleOn: on ? null : before.scheduleOn, scheduleOff: off ? null : before.scheduleOff };
      const { count } = await tx.featureFlag.updateMany({
        where: { id: cur.id, version: cur.version },
        data: { active, scheduleOn: iso(after.scheduleOn), scheduleOff: iso(after.scheduleOff), version: cur.version + 1, updatedBy: null },
      });
      if (!count) return null;
      await tx.featureFlagHistory.create({ data: { flagId: cur.id, organizationId: orgId, version: cur.version + 1, changedBy: null, before: before as unknown as Prisma.InputJsonValue, after: after as unknown as Prisma.InputJsonValue } });
      await tx.auditLog.create({ data: { organizationId: orgId, actor: actorOf(undefined), action: 'flag.schedule', target: cur.id, metadata: { key: cur.key, environment: cur.environment, active } } });
      return cur.projectId;
    });
    if (projectId) this.ingest.invalidate(projectId);
  }

  // ---------- helpers ----------
  private validate(s: FlagSnapshot, key: string) {
    validateRules(s.filters, s.variants, s.payloads);
    if (s.dependsOn === key) throw new BadRequestException('A flag cannot depend on itself');
    if (s.scheduleOn && s.scheduleOff && new Date(s.scheduleOn).getTime() === new Date(s.scheduleOff).getTime()) throw new BadRequestException('scheduleOn and scheduleOff must differ');
  }

  /** dependsOn must name an existing flag of the same environment and must not close a cycle. */
  private async checkDependency(tx: Tx, projectId: string, env: string, key: string, dependsOn: string | null) {
    let next = dependsOn;
    for (let i = 0; next && i < MAX_DEPENDENCY_CHAIN; i++) {
      if (next === key) throw new BadRequestException('Dependency cycle');
      const dep = await tx.featureFlag.findUnique({ where: { projectId_key_environment: { projectId, key: next, environment: env } }, select: { dependsOn: true } });
      if (!dep) throw new BadRequestException(`dependsOn: flag "${next}" not found in ${env}`);
      next = dep.dependsOn;
    }
    if (next) throw new BadRequestException(`dependsOn: a chain of more than ${MAX_DEPENDENCY_CHAIN} flags is not allowed`);
  }

  private data(s: FlagSnapshot) {
    return {
      name: s.name, description: s.description, active: s.active, filters: s.filters as Prisma.InputJsonValue, rolloutPercent: s.rolloutPercent,
      variants: json(s.variants), payloads: json(s.payloads), serverOnly: s.serverOnly,
      scheduleOn: iso(s.scheduleOn), scheduleOff: iso(s.scheduleOff), dependsOn: s.dependsOn,
    };
  }
}
