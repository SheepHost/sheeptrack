import { randomBytes } from 'node:crypto';
import { domainToUnicode } from 'node:url';
import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { config } from '@sheeptrack/server/config.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { runLocked, withAdvisoryLock } from '@sheeptrack/server/core/lock.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { safeFetch } from '@sheeptrack/server/core/ssrf.js';
import type { Principal } from '@sheeptrack/server/core/tenant-context.js';
import { TooManyRequestsException } from '@sheeptrack/server/core/too-many-requests.js';
import { type CustomDomain, Prisma } from '@sheeptrack/server/generated/prisma/client.js';
import { CUSTOM_DOMAIN_GRACE_DAYS, DOMAIN_CHECK_PATH, type CustomHostEntry, type CustomHosts, graceOver } from '@sheeptrack/server/modules/custom-hosts.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { checkDns, defaultResolver, dnsRecords, type DnsResolver, type DnsResult } from './dns-check.js';
import { DokployClient, DokployError } from './dokploy.js';
import { parseHostname } from './hostname.js';

export type DomainStatus = 'pending_dns' | 'waiting_operator' | 'cert_pending' | 'active' | 'error' | 'removed';

/** One row of custom_domain_index(): every organization, no token. */
export interface IndexRow {
  id: string; organization_id: string; project_id: string | null; hostname: string; status: DomainStatus; last_error: string | null; last_error_detail: string | null;
  verified_at: Date | null; activated_at: Date | null; dokploy_domain_id: string | null; next_check_at: Date; module_lost_at: Date | null; removed_at: Date | null;
  created_at: Date; organization_name: string; project_name: string | null;
}

export type ProbeResult = { ok: true } | { ok: false; detail: string };

/** One check pass of a domain: its row, updated as the steps write it. */
interface StepContext { orgId: string; id: string; now: Date; r: CustomDomain }

/** Domains per project: a site needs one, a few cover staging and a second brand. */
export const MAX_DOMAINS_PER_PROJECT = 5;
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** How long a removed host stays closed (404) after Dokploy dropped it: a compose target only applies the change at its next deployment. */
const TOMBSTONE_MS = 30 * 24 * HOUR;
const REFRESH_MS = 30_000;
const TICK_MS = MINUTE;
const PER_TICK = 50;
const CHECK_NOW_COOLDOWN_S = 10;

/** When to look again, by state: often while the customer is setting DNS up or the certificate is coming, rarely once it works. */
export function nextCheckDelay(status: DomainStatus, createdAt: Date, verifiedAt: Date | null, now: Date): number {
  const since = (d: Date) => now.getTime() - d.getTime();
  const settingUp = () => (since(createdAt) < 48 * HOUR ? 5 * MINUTE : 6 * HOUR);
  switch (status) {
    case 'pending_dns': return settingUp();
    case 'cert_pending':
    case 'waiting_operator': return verifiedAt && since(verifiedAt) < HOUR ? 2 * MINUTE : 15 * MINUTE;
    case 'error': return verifiedAt ? 30 * MINUTE : settingUp();
    case 'active': return 6 * HOUR;
    case 'removed': return 6 * HOUR;
  }
}

const bad = (message: string, reason: string) => new BadRequestException({ statusCode: 400, message, reason });

/**
 * Paid module `custom_domain`: a project's tracking subdomain on the customer's own site.
 * - Lifecycle: pending_dns (CNAME + TXT expected) -> verified -> cert_pending (registered in Dokploy, waiting for the certificate) or
 *   waiting_operator (no Dokploy API: the operator adds it by hand) -> active once https://<host>/.well-known/sheeptrack-domain answers
 *   with this domain's id, end to end. `error` carries the exact reason; a verified domain keeps routing through it.
 * - Host routing (CustomHosts, for the core's middleware): an in-memory index of verified and removed host names, reloaded every 30 s on
 *   every replica, so no request ever waits for the database. Unverified rows never close a host, so registering someone else's name blocks nobody.
 * - Losing the module: the periodic job stamps module_lost_at; ingestion keeps working for 30 days, then answers 402 (see core ingest).
 */
@Injectable()
export class CustomDomainService implements CustomHosts, OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('CustomDomain');
  private hosts = new Map<string, CustomHostEntry>();
  private active = new Map<string, { hostname: string; moduleLostAt: Date | null }>();
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private ticking = false;
  private loaded = false;
  /** Replaceable in tests: DNS answers, the end-to-end HTTPS probe, Dokploy and the clock. */
  resolver: DnsResolver = defaultResolver();
  probe: (hostname: string, id: string) => Promise<ProbeResult> = probeHttps;
  dokploy: DokployClient | undefined = config.customDomain.dokploy ? new DokployClient(config.customDomain.dokploy) : undefined;
  now = () => new Date();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  async onModuleInit() {
    await this.refresh().catch((e: Error) => this.log.error(`custom domains: index not loaded (${e.message}); customer hosts answer 503 until the next refresh`));
    // Plain timers rather than @nestjs/schedule: ee/ declares no dependency on it. The job takes a lock, so replicas never check twice.
    this.timers.push(
      setInterval(() => { this.refresh().catch((e: Error) => this.log.warn(`custom domains: refresh failed (${e.message})`)); }, REFRESH_MS),
      setInterval(() => { this.tick().catch((e: Error) => this.log.error(`custom domains: job failed (${e.message})`)); }, TICK_MS),
    );
    for (const t of this.timers) t.unref();
  }
  onModuleDestroy() { for (const t of this.timers) clearInterval(t); }

  /** The instance's own names, refused as customer domains and never looked up by the host routing. */
  ownHosts(): string[] {
    return [new URL(config.publicUrl).hostname, config.customDomain.cnameTarget, ...(config.playerOrigin ? [new URL(config.playerOrigin).hostname] : [])];
  }

  mode(): 'dokploy' | 'manual' { return this.dokploy ? 'dokploy' : 'manual'; }

  // ---------- host routing (CustomHosts) ----------
  lookup(hostname: string): CustomHostEntry | undefined { return this.hosts.get(hostname); }
  ready(): boolean { return this.loaded; }

  async activeHostFor(projectId: string): Promise<string | null> {
    const a = this.active.get(projectId);
    return a && !graceOver(a, this.now().getTime()) ? `https://${a.hostname}` : null;
  }

  private rows(): Promise<IndexRow[]> {
    return this.prisma.$queryRaw<IndexRow[]>`SELECT * FROM custom_domain_index()`;
  }

  /** Rebuilds the routing index: verified rows route to their project; removed ones (or whose project is gone) stay closed. */
  async refresh(rows?: IndexRow[]): Promise<void> {
    const all = rows ?? (await this.rows());
    const hosts = new Map<string, CustomHostEntry>();
    const active = new Map<string, { hostname: string; moduleLostAt: Date | null }>();
    for (const r of all) {
      if (!r.verified_at) continue;
      const live = r.status !== 'removed' && !!r.project_id;
      if (!live && hosts.get(r.hostname)?.projectId) continue; // a live owner wins over an old tombstone of the same name
      hosts.set(r.hostname, { id: r.id, hostname: r.hostname, orgId: r.organization_id, projectId: live ? r.project_id : null, moduleLostAt: r.module_lost_at });
      if (live && r.status === 'active' && r.project_id && !active.has(r.project_id)) active.set(r.project_id, { hostname: r.hostname, moduleLostAt: r.module_lost_at });
    }
    this.hosts = hosts;
    this.active = active;
    this.loaded = true;
  }

  // ---------- project API ----------
  async view(orgId: string, projectId: string) {
    const [rows, moduleActive] = await Promise.all([
      this.prisma.withOrg(orgId, (tx) => tx.customDomain.findMany({ where: { projectId, status: { not: 'removed' } }, orderBy: { createdAt: 'asc' } })),
      this.gate.has(orgId, 'custom_domain'),
    ]);
    const lost = rows.map((r) => r.moduleLostAt).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
    return {
      tenancy: config.tenancyMode, mode: this.mode(), needsRedeploy: !!this.dokploy?.needsRedeploy, target: config.customDomain.cnameTarget, moduleActive,
      graceEndsAt: lost ? new Date(lost.getTime() + CUSTOM_DOMAIN_GRACE_DAYS * 24 * HOUR) : null, max: MAX_DOMAINS_PER_PROJECT,
      domains: rows.map((r) => this.present(r)),
    };
  }

  private present(r: { id: string; hostname: string; verificationToken: string; status: string; lastError: string | null; lastErrorDetail: string | null; verifiedAt: Date | null; activatedAt: Date | null; lastCheckedAt: Date | null; nextCheckAt: Date; createdAt: Date }) {
    return {
      id: r.id, hostname: r.hostname, displayName: domainToUnicode(r.hostname) || r.hostname, status: r.status as DomainStatus, lastError: r.lastError, lastErrorDetail: r.lastErrorDetail,
      verifiedAt: r.verifiedAt, activatedAt: r.activatedAt, lastCheckedAt: r.lastCheckedAt, nextCheckAt: r.nextCheckAt, createdAt: r.createdAt,
      url: `https://${r.hostname}`, records: dnsRecords(r.hostname, r.verificationToken, config.customDomain.cnameTarget),
    };
  }

  async add(orgId: string, projectId: string, principal: Principal | undefined, input: unknown) {
    const parsed = parseHostname(input, this.ownHosts());
    if (!parsed.ok) throw bad(`This host name cannot be used (${parsed.reason})`, `hostname_${parsed.reason}`);
    const hostname = parsed.hostname;
    const row = await this.prisma.withOrg(orgId, async (tx) => {
      const count = await tx.customDomain.count({ where: { projectId, status: { not: 'removed' } } });
      if (count >= MAX_DOMAINS_PER_PROJECT) throw bad(`At most ${MAX_DOMAINS_PER_PROJECT} domains per project`, 'too_many');
      if (await tx.customDomain.findFirst({ where: { projectId, hostname, status: { not: 'removed' } }, select: { id: true } })) throw new ConflictException({ statusCode: 409, message: 'This project already has this domain', reason: 'duplicate' });
      return tx.customDomain.create({ data: { organizationId: orgId, projectId, hostname, verificationToken: randomBytes(16).toString('hex') } });
    }).catch((e: unknown) => {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException({ statusCode: 409, message: 'This project already has this domain', reason: 'duplicate' });
      throw e;
    });
    await this.audit.log(orgId, principal, 'custom_domain.add', row.id, { hostname, projectId });
    // Taken by another organization already (verified there): say it now rather than after the customer edited the DNS.
    if (this.hosts.get(hostname)?.projectId) {
      await this.prisma.withOrg(orgId, (tx) => tx.customDomain.update({ where: { id: row.id }, data: { status: 'error', lastError: 'hostname_taken', lastErrorDetail: null, lastCheckedAt: this.now() } }));
      return this.one(orgId, row.id);
    }
    return this.check(orgId, row.id, { manual: false });
  }

  async one(orgId: string, id: string) {
    const r = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.findUnique({ where: { id } }));
    if (!r || r.status === 'removed') throw new NotFoundException();
    return this.present(r);
  }

  /** "Check now": throttled per domain; a check already running elsewhere (job, another click) returns the current state. */
  async checkNow(orgId: string, projectId: string, id: string) {
    const r = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.findFirst({ where: { id, projectId, status: { not: 'removed' } } }));
    if (!r) throw new NotFoundException();
    const since = r.lastCheckedAt ? (this.now().getTime() - r.lastCheckedAt.getTime()) / 1000 : Infinity;
    if (since < CHECK_NOW_COOLDOWN_S) throw new TooManyRequestsException(Math.ceil(CHECK_NOW_COOLDOWN_S - since), 'Checked a moment ago: try again in a few seconds');
    return this.check(orgId, id, { manual: true });
  }

  async remove(orgId: string, projectId: string, principal: Principal | undefined, id: string) {
    const r = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.findFirst({ where: { id, projectId, status: { not: 'removed' } } }));
    if (!r) throw new NotFoundException();
    let verified = false;
    await withAdvisoryLock(`custom-domain:${id}`, async () => {
      // Read again under the lock: a check may have verified it (and registered it in Dokploy) since the read above.
      const cur = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.findFirst({ where: { id, projectId, status: { not: 'removed' } } }));
      if (!cur) return;
      verified = !!cur.verifiedAt;
      if (!verified) {
        // Never routed: nothing to keep closed.
        await this.prisma.withOrg(orgId, (tx) => tx.customDomain.delete({ where: { id } }));
        return;
      }
      await this.prisma.withOrg(orgId, (tx) => tx.customDomain.update({ where: { id }, data: { status: 'removed', removedAt: this.now(), nextCheckAt: this.now() } }));
    }).then((ran) => { if (!ran) throw new ConflictException({ statusCode: 409, message: 'A check of this domain is running: try again in a few seconds', reason: 'busy' }); });
    await this.audit.log(orgId, principal, 'custom_domain.remove', id, { hostname: r.hostname, projectId });
    await this.refresh().catch(() => undefined);
    if (verified) await this.releaseTombstone(orgId, id).catch(() => undefined); // retried by the job when Dokploy is down
    return { removed: true };
  }

  // ---------- checks ----------
  /** One pass of the state machine for a domain, under its lock. Returns the domain as the API shows it. */
  async check(orgId: string, id: string, _opts: { manual: boolean }) {
    const ran = await withAdvisoryLock(`custom-domain:${id}`, () => this.step(orgId, id));
    if (!ran) this.log.debug?.(`custom domain ${id}: check already running`);
    await this.refresh().catch(() => undefined);
    return this.one(orgId, id);
  }

  private async step(orgId: string, id: string): Promise<void> {
    const found = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.findUnique({ where: { id } }));
    if (!found || found.status === 'removed' || !found.projectId) return;
    const c: StepContext = { orgId, id, now: this.now(), r: found };
    const dns = await checkDns(this.resolver, found.hostname, found.verificationToken, config.customDomain.cnameTarget);
    if (!(await this.verifyStep(c, dns))) return;
    if (!(await this.registerStep(c))) return;
    await this.probeStep(c);
  }

  /** Saves the outcome of a pass; the next check is scheduled from the row as it stands now (verified or not). */
  private save(c: StepContext, status: DomainStatus, data: Prisma.CustomDomainUpdateInput = {}) {
    const { orgId, id, now, r } = c;
    return this.prisma.withOrg(orgId, (tx) => tx.customDomain.update({
      where: { id }, data: { lastError: null, lastErrorDetail: null, ...data, status, lastCheckedAt: now, nextCheckAt: new Date(now.getTime() + nextCheckDelay(status, r.createdAt, r.verifiedAt, now)) },
    }));
  }

  private fail(c: StepContext, status: DomainStatus, reason: string, detail?: string | null) {
    return this.save(c, status, { lastError: reason, lastErrorDetail: detail ?? null });
  }

  /** DNS step: verifies a new domain (records right and module held), or reports a verified one whose records moved. False when the pass stops here. */
  private async verifyStep(c: StepContext, dns: DnsResult): Promise<boolean> {
    if (c.r.verifiedAt) {
      // Verified, and the customer moved the record: reported, and the host keeps routing. A resolver hiccup changes nothing.
      if (dns.ok || dns.transient) return true;
      await this.fail(c, 'error', dns.reason, dns.detail);
      return false;
    }
    if (!dns.ok) {
      await this.fail(c, 'pending_dns', dns.reason, dns.detail);
      return false;
    }
    // Verifying needs the module; a domain verified earlier keeps routing through the grace period.
    if (!(await this.gate.has(c.orgId, 'custom_domain'))) {
      await this.fail(c, 'pending_dns', 'module_required');
      return false;
    }
    try {
      c.r = await this.prisma.withOrg(c.orgId, (tx) => tx.customDomain.update({ where: { id: c.id }, data: { verifiedAt: c.now, status: this.dokploy ? 'cert_pending' : 'waiting_operator' } }));
    } catch (e) {
      // Another organization verified the same name first: one live owner per host name (unique index).
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      await this.fail(c, 'error', 'hostname_taken');
      return false;
    }
    this.log.log(`custom domain ${c.r.hostname} verified (organization ${c.orgId})`);
    return true;
  }

  /** Dokploy step: registers the host once (HTTPS, Let's Encrypt). False when the pass stops here (Dokploy down or refusing). */
  private async registerStep(c: StepContext): Promise<boolean> {
    if (!this.dokploy || c.r.dokployDomainId) return true;
    try {
      const domainId = await this.dokploy.ensure(c.r.hostname);
      c.r = await this.prisma.withOrg(c.orgId, (tx) => tx.customDomain.update({ where: { id: c.id }, data: { dokployDomainId: domainId } }));
      this.log.log(`custom domain ${c.r.hostname} registered in Dokploy`);
      return true;
    } catch (e) {
      if (!(e instanceof DokployError)) throw e;
      this.log.warn(`custom domain ${c.r.hostname}: ${e.message}`);
      await this.fail(c, 'error', e.reason, e.detail);
      return false;
    }
  }

  /** HTTPS step: the end-to-end probe makes the domain active. */
  private async probeStep(c: StepContext): Promise<void> {
    const probe = await this.probe(c.r.hostname, c.r.id);
    if (c.r.status === 'active') {
      // Active stays active (the operator may have routed it by hand where the probe cannot see it); a failing probe is only reported.
      await this.save(c, 'active', probe.ok ? {} : { lastError: 'https_failed', lastErrorDetail: probe.detail ?? null });
      return;
    }
    if (probe.ok) {
      this.log.log(`custom domain ${c.r.hostname} active`);
      await this.save(c, 'active', { activatedAt: c.r.activatedAt ?? c.now });
      return;
    }
    await this.fail(c, this.dokploy ? 'cert_pending' : 'waiting_operator', 'https_failed', probe.detail);
  }

  /**
   * A verified domain that was removed (or whose project was deleted): out of Dokploy, then kept as a closed host for 30 days (a compose
   * target applies the change at its next deployment) before the row goes. Without the Dokploy API the operator removes the host by hand
   * and then forgets the row (Administration > Domains).
   */
  private async releaseTombstone(orgId: string, id: string): Promise<void> {
    let r = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.findUnique({ where: { id } }));
    if (!r) return;
    if (r.status !== 'removed') r = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.update({ where: { id }, data: { status: 'removed', removedAt: this.now() } }));
    if (!this.dokploy) return;
    if (r.dokployDomainId) {
      // The same name may be live again for another project (re-added, Dokploy entry reused): its route is not this row's to delete.
      const tomb = r;
      const shared = (await this.rows()).some((x) => x.id !== id && x.verified_at && x.status !== 'removed' && x.project_id
        && (x.hostname === tomb.hostname || x.dokploy_domain_id === tomb.dokployDomainId));
      if (!shared) await this.dokploy.remove(r.hostname, r.dokployDomainId);
      await this.prisma.withOrg(orgId, (tx) => tx.customDomain.update({ where: { id }, data: { dokployDomainId: null } }));
      this.log.log(`custom domain ${r.hostname} ${shared ? 'released (its Dokploy entry serves a live domain of the same name)' : 'removed from Dokploy'}`);
    } else if (r.removedAt && this.now().getTime() - r.removedAt.getTime() > TOMBSTONE_MS) {
      // Forgetting the row reopens the host to the whole application: only once the proxy no longer routes it here (a compose keeps
      // its old domains until it is redeployed).
      if ((await this.probe(r.hostname, r.id)).ok) {
        this.log.warn(`custom domain ${r.hostname}: removed ${TOMBSTONE_MS / 86_400_000}+ days ago but still routed here; redeploy to drop it`);
        return;
      }
      await this.prisma.withOrg(orgId, (tx) => tx.customDomain.delete({ where: { id } }));
    }
  }

  /** Periodic job: module grace stamps, due checks, tombstones. One replica at a time. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await runLocked(this.log, 'custom-domains', () => this.runJob());
    } finally {
      this.ticking = false;
    }
  }

  async runJob(): Promise<void> {
    const rows = await this.rows();
    const now = this.now();
    await this.stampModuleLoss(rows, now);
    let done = 0;
    // One row after the other on purpose: the PER_TICK budget, the per-domain locks and the Dokploy API (one call at a time) all assume it.
    for (const r of rows) {
      if (done >= PER_TICK) break;
      const work = this.jobWork(r, now);
      if (!work) continue;
      if (work.counts) done++; // counted even when it fails: a failing domain must not stall the budget of the others
      try {
        await work.run();
      } catch (e) {
        this.log.warn(`custom domain ${r.hostname}: ${(e as Error).message}`);
      }
    }
    await this.refresh().catch(() => undefined);
  }

  /**
   * Stamps module_lost_at on the domains of organizations that lost the module (starts the grace period), clears it where it came back.
   * One organization after the other, like the rest of the job: a background task that must not burst the database pool or the billing checks.
   */
  private async stampModuleLoss(rows: IndexRow[], now: Date): Promise<void> {
    const orgs = [...new Set(rows.filter((r) => r.status !== 'removed').map((r) => r.organization_id))];
    for (const orgId of orgs) {
      const has = await this.gate.has(orgId, 'custom_domain').catch(() => null);
      if (has === null) continue;
      const n = await this.prisma.withOrg(orgId, (tx) => tx.customDomain.updateMany({
        where: has ? { moduleLostAt: { not: null } } : { moduleLostAt: null }, data: { moduleLostAt: has ? null : now },
      }));
      if (!n.count) continue;
      const change = has ? 'back' : `lost, ${CUSTOM_DOMAIN_GRACE_DAYS}-day grace period starts`;
      this.log.log(`custom domains of organization ${orgId}: module ${change}`);
    }
  }

  /** What the job does with one row, if anything; `counts`: a check or a tombstone release uses the PER_TICK budget, a plain delete does not. */
  private jobWork(r: IndexRow, now: Date): { counts: boolean; run: () => Promise<unknown> } | undefined {
    const tomb = r.status === 'removed' || !r.project_id;
    if (tomb && r.verified_at) {
      const expired = !!this.dokploy && !!r.removed_at && now.getTime() - r.removed_at.getTime() > TOMBSTONE_MS;
      if (!r.dokploy_domain_id && r.status === 'removed' && !expired) return undefined;
      return { counts: true, run: () => this.releaseTombstone(r.organization_id, r.id) };
    }
    if (tomb) {
      // Project deleted before verification.
      return { counts: false, run: () => this.prisma.withOrg(r.organization_id, (tx) => tx.customDomain.delete({ where: { id: r.id } })) };
    }
    if (r.next_check_at.getTime() > now.getTime()) return undefined;
    return { counts: true, run: () => withAdvisoryLock(`custom-domain:${r.id}`, () => this.step(r.organization_id, r.id)) };
  }

  // ---------- operator ----------
  async operatorList() {
    const rows = await this.rows();
    return {
      mode: this.mode(), needsRedeploy: !!this.dokploy?.needsRedeploy, target: config.customDomain.cnameTarget,
      domains: rows.map((r) => ({
        id: r.id, hostname: r.hostname, displayName: domainToUnicode(r.hostname) || r.hostname, status: r.status, lastError: r.last_error, lastErrorDetail: r.last_error_detail,
        verifiedAt: r.verified_at, activatedAt: r.activated_at, removedAt: r.removed_at, createdAt: r.created_at, moduleLostAt: r.module_lost_at,
        inDokploy: !!r.dokploy_domain_id, organizationId: r.organization_id, organizationName: r.organization_name, projectName: r.project_name,
      })),
    };
  }

  private async indexRow(id: string): Promise<IndexRow> {
    const r = (await this.rows()).find((x) => x.id === id);
    if (!r) throw new NotFoundException();
    return r;
  }

  /** The operator's own journal (Administration > Journal), next to the organization's audit log. */
  private journal(principal: Principal | undefined, action: string, target: string | null, orgId: string | null, metadata: Prisma.InputJsonValue) {
    const actor = principal?.kind === 'user' ? `user:${principal.id}` : 'system';
    return this.prisma.operatorAudit.create({ data: { actor, action, target, organizationId: orgId, metadata } });
  }

  /** The operator added the host in the proxy by hand (or the probe cannot reach the instance from inside): mark it active. */
  async operatorActivate(principal: Principal | undefined, id: string) {
    const r = await this.indexRow(id);
    if (!r.verified_at || r.status === 'removed' || !r.project_id) throw bad('Only a verified domain can be made active', 'not_verified');
    const now = this.now();
    await this.prisma.withOrg(r.organization_id, (tx) => tx.customDomain.update({ where: { id }, data: { status: 'active', activatedAt: r.activated_at ?? now, lastError: null, lastErrorDetail: null, nextCheckAt: new Date(now.getTime() + 6 * HOUR) } }));
    await this.audit.log(r.organization_id, principal, 'custom_domain.activate', id, { hostname: r.hostname, by: 'operator' });
    await this.journal(principal, 'custom_domain.activate', id, r.organization_id, { hostname: r.hostname });
    await this.refresh();
    return { id, status: 'active' as const };
  }

  /**
   * The operator removed a closed host from the proxy: the row goes, and the host name stops being reserved.
   * A verified domain in error (its DNS moved away) can be released the same way, so the real owner of the name can claim it.
   */
  async operatorForget(principal: Principal | undefined, id: string) {
    let r = await this.indexRow(id);
    if (r.status === 'error' && r.verified_at && r.project_id) {
      await this.prisma.withOrg(r.organization_id, (tx) => tx.customDomain.update({ where: { id }, data: { status: 'removed', removedAt: this.now() } }));
      await this.audit.log(r.organization_id, principal, 'custom_domain.release', id, { hostname: r.hostname, by: 'operator' });
      await this.journal(principal, 'custom_domain.release', id, r.organization_id, { hostname: r.hostname });
      await this.releaseTombstone(r.organization_id, id).catch((e: Error) => this.log.warn(`custom domain ${r.hostname}: ${e.message}`));
      await this.refresh();
      r = await this.indexRow(id).catch(() => r);
      if (this.dokploy) return { forgotten: false, released: true };
    }
    if (r.status !== 'removed' && r.project_id) throw bad('Only a removed domain, or one in error, can be forgotten', 'not_removed');
    if (r.dokploy_domain_id) throw bad('This domain is still registered in Dokploy: the job removes it first', 'still_in_dokploy');
    if ((await this.probe(r.hostname, r.id)).ok) throw bad('This host still reaches the instance: take it out of the proxy first', 'still_routed');
    await this.prisma.withOrg(r.organization_id, (tx) => tx.customDomain.delete({ where: { id } }));
    await this.audit.log(r.organization_id, principal, 'custom_domain.forget', id, { hostname: r.hostname, by: 'operator' });
    await this.journal(principal, 'custom_domain.forget', id, r.organization_id, { hostname: r.hostname });
    await this.refresh();
    return { forgotten: true };
  }

  async operatorRedeploy(principal: Principal | undefined) {
    if (!this.dokploy?.needsRedeploy) throw bad('Only a Dokploy compose target needs a redeploy', 'no_compose');
    try {
      await this.dokploy.redeploy();
    } catch (e) {
      if (e instanceof DokployError) throw new BadRequestException({ statusCode: 400, message: e.message, reason: e.reason, detail: e.detail });
      throw e;
    }
    await this.journal(principal, 'custom_domain.redeploy', null, null, {});
    return { requested: true };
  }
}

/**
 * GET https://<host>/.well-known/sheeptrack-domain through the SSRF-guarded client (the customer controls the DNS): ok when it answers with
 * this domain's id, which proves DNS, proxy route and certificate together.
 */
export async function probeHttps(hostname: string, id: string): Promise<ProbeResult> {
  try {
    const res = await safeFetch(`https://${hostname}${DOMAIN_CHECK_PATH}`, { headers: { accept: 'application/json' } });
    if (!res.ok) { void res.body?.cancel().catch(() => undefined); return { ok: false, detail: `HTTP ${res.status}` }; }
    const body = (await res.json().catch(() => null)) as { id?: unknown } | null;
    return body?.id === id ? { ok: true } : { ok: false, detail: 'another server answered' };
  } catch (e) {
    const cause = (e as { cause?: { code?: string; message?: string } }).cause;
    return { ok: false, detail: (cause?.code ?? cause?.message ?? (e as Error).message).slice(0, 120) };
  }
}
