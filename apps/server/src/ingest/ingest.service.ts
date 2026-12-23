import { BadRequestException, ForbiddenException, HttpException, Injectable, Logger, PayloadTooLargeException, UnauthorizedException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import type { Request } from 'express';
import { gzipSync } from 'node:zlib';
import {
  LIMITS, evaluateFlag,
  type ConsentCategory, type ConsentState, type FlagDefinition, type FlagsResponse, type RemoteConfig,
} from '@sheeptrack/protocol';
import { Prisma, type ConsentConfig } from '../generated/prisma/client.js';
import { FRUSTRATION_SQL } from '../replay/replay-workflow.lib.js';
import { isReplayState, type RefusalReason } from '../replay/replay-status.lib.js';
import { sha256 } from '../core/crypto.js';
import { isStorableText } from '../core/text.js';
import { GeoService } from '../core/geo.service.js';
import { MetricsService } from '../core/metrics.service.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import { S3Service, objectKey } from '../core/s3.service.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { UsageService, usagePeriod, type OrgLimits } from '../core/usage.service.js';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { creditsUsable } from '../billing/credits.js';
import { UUID_RE } from '../auth/auth.guard.js';
import { ipBucket, sniffApiKey } from './guard.lib.js';
import { customHostOf, graceOver } from '../modules/custom-hosts.js';
import { ModuleRequiredException } from '../modules/gate.js';
import { CohortsService } from '../cohorts/cohorts.service.js';
import { effectiveActive, toFlagDefinition } from '../flags/flags.lib.js';
import { exemptOn, servedTexts } from '../consent/consent.lib.js';
import {
  SESSION_ID_RE, TtlCache, isId, MAX_SEQ, parseSeq, clampTs, cohortIds, consoleLevels, consentAllows, errorFingerprint, fromDevice, narrowStrict, parseConsentReceipt, withdrawChoices, flagProps, inflate, isCheckpoint, isGzip, isObject, isServerOnly, originAllowed, parseJson, refererOrigin, parseUA, resolveCohorts,
  type CleanEvent, type ConsentChoices, type ConsentLogLite, type ConsentPolicy, type parseBatch,
} from './ingest.lib.js';

export interface DoctorCheck { id: string; ok: boolean; message: string; fix?: string }

export interface ProjectCtx {
  id: string;
  orgId: string;
  allowedOrigins: string[];
  allowedAppIds: string[];
  environmentDefault: 'prod' | 'dev';
  eventSampleRate: number;
  sessionSampleRate: number;
  replaySampleRate: number;
  replayQuotaMonth: number | null;
  settings: Record<string, unknown>;
  limits: OrgLimits;
  suspended: boolean;
  /**
   * Usage beyond the monthly quotas is paid with credit points (switched on, paid plan, positive balance; hosted offer only). Cached with
   * the project (30 s). The balance only drops when CreditsService debits (every minute, from counters flushed every 10 s), so extra
   * usage stops up to about 100 s after the balance reaches 0: the small overshoot the credits accept.
   */
  credits: boolean;
}

const CACHE_MS = 30_000;
const REFUSAL_CACHE_MS = 3_600_000;
const MAX_CACHED_REFUSALS = 100_000;
const FLAGS_CACHE_MS = 10_000; // NFR-15: flag changes visible in < 30 s
const IP_RPS = 200;
const FLAGS_IP_RPS = 3; // sustained per IP, burst 30
const FLAGS_KEY_RPS = 100;
// Callers that have not shown a valid key cost the server a key lookup and, on body endpoints, a decompression + JSON parse:
// they share a small budget per IP (IPv6: per /64), apart from the budget of valid keys.
const sortedChoices = (c: unknown) => JSON.stringify(Object.entries(c as Record<string, boolean>).sort(([a], [b]) => (a < b ? -1 : 1)));
const sameChoices = (a: unknown, b: unknown) => sortedChoices(a) === sortedChoices(b);
/** True when `next` turns off a category (other than necessary) that `prev` granted: a withdrawal of a real grant. */
const takesBack = (prev: ConsentChoices | undefined, next: ConsentChoices) =>
  !!prev && Object.entries(prev).some(([k, v]) => k !== 'necessary' && v === true && next[k as ConsentCategory] !== true);
const CONSENT_IP_RPS = 20; // consent receipts per IP, sustained (burst 5x): an office or a CGNAT address shares it between many visitors
const CONSENT_PROJECT_RPS = 50; // receipts per project for consent ids not seen before, sustained (burst 4x): 4 million a day, above any real banner traffic
const CONSENT_BACKSTOP_RPS = CONSENT_PROJECT_RPS * 3; // every stored change of a project (withdrawals of a grant excluded), sustained (burst 4x): 150 a second, a safety net above real traffic
const CONSENT_WITHDRAW_IP_RPS = 5; // withdrawals over the per-IP limit, per IP (burst 5x): each costs a database read, and is stored only if it takes back a grant
const CONSENT_ID_BURST = 5; // changes stored for one consent id: a visitor changes their mind a few times, not hundreds
const CONSENT_ID_RPS = 0.1; // ...and then one more every 10 seconds
const CONSENT_DEDUP_MS = 60_000; // a receipt identical to the newest one stored for the same consent id, less than this long ago, is answered with that row and not stored again
const ANON_RPS = 20; // sustained, burst 50
const ANON_BURST = 50;
const MAX_PROVEN_KEYS = 10_000;
const MAX_CACHED_PROJECTS = 50_000; // valid keys and cached "unknown key" answers: random keys must not grow the map without bound
const MAX_INFLATED = 4 * LIMITS.replayChunkBytes; // 8 MiB: SDKs flush chunks at ~1 MB raw, and it bounds a gzip bomb

const iso = (d: Date) => d.toISOString();
/** The project's `settings.replay`, as served to SDKs by remoteConfig and enforced on upload. */
const replaySettings = (p: ProjectCtx) => (isObject(p.settings.replay) ? p.settings.replay : {}) as Partial<RemoteConfig['replay']>;
/** What the body endpoints decided before parsing: the key whose per-key budget was already charged, and whether the anonymous budget paid. */
export interface Admission { key?: string; anonPaid: boolean }

/** Upserts lock their rows in this order: concurrent batches touching the same keys cannot deadlock. */
const byKey = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Server-side props of accepted events: user-agent fields on web events (never over what the SDK sent), the country, an error's fingerprint. */
function enrichEvents(events: CleanEvent[], ua: object, country: string | null | undefined) {
  for (const e of events) {
    const props = e.props!;
    if (props.platform === undefined || props.platform === 'web') for (const [k, v] of Object.entries(ua)) props[k] ??= v;
    if (country) props.country = country;
    if (e.event === '$error') {
      const fp = errorFingerprint(props);
      props.fingerprint = fp.fingerprint;
      (e as CleanEvent & { issue?: string }).issue = fp.title;
    }
  }
}

/**
 * The events the insert stored for the first time (`ids`, as the uuid column returns them: lower case), one per id: the same UUID in two
 * cases is one event, and the first one is the row that was stored.
 */
function firstStored(events: CleanEvent[], ids: Set<string>): CleanEvent[] {
  const first = new Map<string, CleanEvent>();
  for (const e of events) {
    const id = e.id.toLowerCase();
    if (ids.has(id) && !first.has(id)) first.set(id, e);
  }
  return [...first.values()];
}

type ReplayChunkBody = Record<string, unknown> & { distinct_id: string; consent: Record<string, unknown>; events: unknown[]; first_ts: number; last_ts: number };

/** Inflates and checks a replay chunk's shape (400 when it is not one). Consent is judged by the caller. */
async function readReplayChunk(body: Buffer, kind: 'dom' | 'frames'): Promise<ReplayChunkBody> {
  const chunk = parseJson(await inflate(body, MAX_INFLATED));
  if (!isObject(chunk) || typeof chunk.distinct_id !== 'string' || !isObject(chunk.consent) || !Array.isArray(chunk.events)
    || !Number.isFinite(chunk.first_ts) || !Number.isFinite(chunk.last_ts) || (kind === 'frames' && !Array.isArray(chunk.frames))) {
    throw new BadRequestException('Invalid replay chunk');
  }
  if (!isId(chunk.distinct_id)) throw new BadRequestException('Invalid replay chunk'); // same rule as an event's distinct_id (a NUL would also fail the sessions upsert)
  return chunk as ReplayChunkBody;
}

@Injectable()
export class IngestService {
  private readonly log = new Logger('Ingest');
  private readonly limiter = new RateLimiter();
  private readonly flagsLimiter = new RateLimiter();
  private readonly anonLimiter = new RateLimiter();
  private readonly consentLimiter = new RateLimiter();
  /** Keys that passed a lookup recently (same lifetime as the project cache): they skip the anonymous budget. */
  private readonly proven = new Map<string, number>();
  private readonly projects = new TtlCache<ProjectCtx | null>(CACHE_MS, MAX_CACHED_PROJECTS); // null cached too: an unknown key costs one query per 30 s
  private readonly consentConfigs = new TtlCache<ConsentConfig | null>(CACHE_MS);
  private readonly consentLogs = new TtlCache<ConsentLogLite | null>(CACHE_MS);
  private readonly flagSets = new TtlCache<{ all: FlagDefinition[]; pub: FlagDefinition[]; etag: string }>(FLAGS_CACHE_MS);
  /** The last replay refusal written on each session (noteRefusal), by `project|session`. */
  private readonly refusals = new TtlCache<RefusalReason>(REFUSAL_CACHE_MS, MAX_CACHED_REFUSALS);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3: S3Service,
    private readonly usage: UsageService,
    private readonly geo: GeoService,
    private readonly metrics: MetricsService,
    private readonly cohorts: CohortsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  @Interval(60_000)
  sweep() {
    this.limiter.sweep();
    this.flagsLimiter.sweep();
    this.anonLimiter.sweep();
    this.consentLimiter.sweep();
    const now = Date.now();
    for (const [k, exp] of this.proven) if (exp <= now) this.proven.delete(k);
    for (const c of [this.projects, this.consentConfigs, this.consentLogs, this.flagSets, this.refusals]) c.sweep();
  }

  /**
   * Forgets what is cached about public keys (rotation): the context lives 30 s, and a key revoked at once (overlapDays 0) must stop
   * working now, not at the end of that delay. Per process: other replicas still honour the key until their own entry expires.
   */
  forgetKeys(...keys: (string | null | undefined)[]) {
    for (const k of keys) if (k) { this.projects.delete(k); this.proven.delete(k); }
  }

  /** Drops the cached flag definitions and consent config of a project (called by the admin modules, NFR-15). */
  invalidate(projectId: string) {
    this.flagSets.delete(`${projectId}|prod`);
    this.flagSets.delete(`${projectId}|dev`);
    this.consentConfigs.delete(projectId);
  }

  // ---------- key, origin, rate limits (SEC-08, FR-ORG-06) ----------
  /** First check of every /i/v1 call, before the body is decompressed or parsed. */
  throttleIp(req: Request) {
    const wait = this.limiter.take(`ip:${ipBucket(req.ip)}`, IP_RPS);
    if (wait) throw new TooManyRequestsException(wait);
  }

  /**
   * Before a body is parsed: a key already seen valid (from the query, or read off the head of the body) only has to pass the
   * usual checks and its per-key budget; anything else draws on the small anonymous budget of the IP, so a client without a
   * valid key cannot make the server parse 2 MiB documents at the full per-IP rate.
   * The hint is a guess (the parsed `api_key` wins, and may be another key): when the hint is refused (origin, suspension,
   * budget) the body is still parsed on the anonymous budget and gate() judges the real key. Without anonymous budget left
   * the caller gets the hint's own refusal, as before the guess could be wrong.
   */
  async admitBody(req: Request, queryKey: unknown, inflated: Buffer): Promise<Admission> {
    const hint = sniffApiKey(inflated) ?? (typeof queryKey === 'string' ? queryKey : undefined);
    let refused: HttpException | undefined;
    if (hint && this.isProven(hint)) {
      try {
        await this.gate(req, hint);
        return { key: hint, anonPaid: false };
      } catch (e) {
        if (!(e instanceof HttpException)) throw e;
        refused = e;
      }
    }
    try {
      this.takeAnon(req);
    } catch (e) {
      throw refused ?? e;
    }
    return { anonPaid: true };
  }

  /**
   * Key, origin and per-key limits; the caller ran throttleIp first. `perKeyLimit` false for the cached GETs (config,
   * flag definitions): SDK polls must not eat the event budget of the key. `adm` comes from admitBody: what it already charged is not charged twice.
   */
  async gate(req: Request, apiKey: unknown, perKeyLimit = true, adm?: Admission): Promise<ProjectCtx> {
    const p = await this.authenticate(req, apiKey, adm?.anonPaid);
    if (!perKeyLimit || adm?.key === apiKey) return p;
    const wait = Math.max(
      this.limiter.take(`key:${apiKey}`, p.limits.ingest_rps || LIMITS.requestsPerSecondPerKey), // 0 = unset, as for the org bucket
      p.limits.ingest_rps ? this.limiter.take(`org:${p.orgId}`, p.limits.ingest_rps) : 0,
    );
    if (wait) throw new TooManyRequestsException(wait);
    return p;
  }

  /**
   * Key format, lookup, suspension and origin. A key that is neither proven nor cached (valid or not) costs a database lookup,
   * paid on the anonymous budget: its 429 is the only "slow down" an unknown key can get, and the SDKs rightly retry it.
   * An unknown key (revoked, mistyped) is answered 401 every time, from the cache, however many times it comes back: the
   * SDKs read 401 as "this key is wrong, stop" and 429 as "try again later", so a 429 for a wrong key would make them
   * retry for ever (shared IP, CGNAT, office). The cached answer is free, so it needs no budget at all.
   */
  private async authenticate(req: Request, apiKey: unknown, anonPaid = false): Promise<ProjectCtx> {
    if (typeof apiKey !== 'string' || !apiKey.startsWith('pk_') || apiKey.length > 100 || !isStorableText(apiKey)) return this.authFailed();
    if (!anonPaid && !this.isProven(apiKey) && !this.projects.has(apiKey)) this.takeAnon(req);
    const p = await this.project(apiKey);
    if (!p) return this.authFailed();
    if (this.proven.size < MAX_PROVEN_KEYS) this.proven.set(apiKey, Date.now() + CACHE_MS);
    if (p.suspended) throw new ForbiddenException('Organization suspended');
    this.checkCustomHost(req, p);
    const appId = typeof req.headers['x-app-id'] === 'string' ? req.headers['x-app-id'] : undefined;
    // A same-origin GET (config, flag definitions through a first-party proxy) carries no Origin: its Referer names the page's origin.
    const origin = req.headers.origin ?? (req.method === 'GET' && !appId ? refererOrigin(req.headers.referer) : undefined);
    if (!originAllowed(p, origin, appId)) throw new ForbiddenException('Origin not allowed');
    return p;
  }

  /**
   * On a customer tracking domain (module custom_domain): only the key of the project the domain belongs to, checked on every request
   * (not cached with the key). After the grace period of an organization that lost the module: 402, which the SDKs treat as final (no retry).
   */
  private checkCustomHost(req: Request, p: ProjectCtx) {
    const host = customHostOf(req);
    if (!host) return;
    if (host.projectId !== p.id) throw new ForbiddenException('This domain belongs to another project');
    if (graceOver(host)) throw new ModuleRequiredException('custom_domain');
  }

  private isProven(apiKey: string): boolean {
    return (this.proven.get(apiKey) ?? 0) > Date.now();
  }

  private takeAnon(req: Request) {
    const wait = this.anonLimiter.take(`anon:${ipBucket(req.ip)}`, ANON_RPS, ANON_BURST);
    if (wait) throw new TooManyRequestsException(wait);
  }

  private authFailed(): never {
    throw new UnauthorizedException('Invalid api key');
  }

  private project(publicKey: string): Promise<ProjectCtx | null> {
    return this.projects.get(publicKey, async () => {
      // A rotated-out key keeps working until previous_key_expires_at (public key rotation with overlap).
      const row = await this.prisma.project.findFirst({
        where: { OR: [{ publicKey }, { previousPublicKey: publicKey, previousKeyExpiresAt: { gt: new Date() } }] },
        include: { organization: { include: { plan: true } } },
      });
      return row && {
        id: row.id, orgId: row.organizationId, allowedOrigins: row.allowedOrigins, allowedAppIds: row.allowedAppIds,
        environmentDefault: row.environmentDefault === 'dev' ? 'dev' : 'prod', eventSampleRate: row.eventSampleRate,
        sessionSampleRate: row.sessionSampleRate, replaySampleRate: row.replaySampleRate, replayQuotaMonth: row.replayQuotaMonth,
        settings: isObject(row.settings) ? row.settings : {}, limits: await this.entitlements.limitsFor(row.organization), suspended: row.organization.status === 'suspended',
        // Valid rates too: with a broken rates row nothing would be debited, so extra usage stays refused.
        credits: this.entitlements.hosted && creditsUsable(row.organization) && !!(await this.entitlements.settings()).creditRates,
      };
    });
  }

  // ---------- installation check for humans and coding agents (GET /i/v1/doctor) ----------
  /**
   * Explains why events would not arrive, with the fix for each check. Public like the rest of /i/v1 and reveals only
   * yes/no answers about the key's own project (never the origin list), none beyond what ingestion itself answers. Strict per-IP limit: it is a probe endpoint.
   */
  async doctor(req: Request, key: unknown, origin?: string): Promise<{ ok: boolean; checks: DoctorCheck[] }> {
    const wait = this.flagsLimiter.take(`doctor:${ipBucket(req.ip)}`, FLAGS_IP_RPS);
    if (wait) throw new TooManyRequestsException(wait);
    const p = typeof key === 'string' && key.startsWith('pk_') && key.length <= 100 && isStorableText(key) ? await this.project(key) : null;
    if (!p) return { ok: false, checks: [{ id: 'key', ok: false, message: 'Unknown public key', fix: 'Copy the project public key (pk_…) from Settings > Installation.' }] };
    const host = customHostOf(req);
    // Another project's key on a customer domain: say only that, nothing about that project.
    if (host && host.projectId !== p.id) return { ok: false, checks: [{ id: 'domain', ok: false, message: `${host.hostname} belongs to another project: its ingestion refuses this key (403)`, fix: 'Use the host shown in Settings > Installation of this key\'s project, or the instance URL.' }] };
    const checks: DoctorCheck[] = [{ id: 'key', ok: true, message: 'Public key is valid' }];
    if (host && graceOver(host)) checks.push({ id: 'domain', ok: false, message: `The custom domain ${host.hostname} is off: the organization no longer has the custom_domain module (402)`, fix: 'Switch the module back on in Organization > Plan, or point the SDK at the instance URL.' });
    if (p.suspended) checks.push({ id: 'organization', ok: false, message: 'Organization suspended: ingestion is refused', fix: 'Contact the instance operator.' });
    if (origin) {
      const ok = originAllowed(p, origin);
      checks.push(ok ? { id: 'origin', ok, message: `${origin} is allowed` }
        : { id: 'origin', ok, message: `${origin} is not an allowed origin: browsers get 403 "Origin not allowed"`, fix: `Add ${origin} in Settings > Project > Allowed origins (wildcards such as https://*.example.com work).` });
    } else if (!p.allowedOrigins.length) {
      checks.push({ id: 'origin', ok: false, message: 'No allowed origin: every browser request is refused', fix: 'Add your site origins in Settings > Project > Allowed origins, then re-run with &origin=https://your-site.' });
    }
    const banner = await this.consentConfig(p), exempt = exemptOn(await this.publishedConsent(p));
    checks.push({ id: 'consent', ok: true, message: banner
      ? `Consent banner published: the SDK shows it and stores ids only after the visitor agrees${exempt ? '; until then, strict exempt measurement only (page views, clicks, scroll depth)' : ''}`
      : exempt ? 'No consent banner published, strict exempt measurement on: page views, clicks and scroll depth only, without cookies or storage; publish a banner in Consent to go further'
        : 'No consent banner published: the SDK measures without cookies or storage (no replay). Visitors in the EU must consent to this: publish a banner, or turn on strict exempt measurement, in Consent' });
    // Yes/no only: a timestamp would expose the site's live activity to anyone holding the (public) key.
    const [hit] = await this.prisma.withOrg(p.orgId, (tx) => tx.$queryRaw<unknown[]>`SELECT 1 FROM events WHERE project_id = ${p.id}::uuid LIMIT 1`);
    checks.push(hit ? { id: 'events', ok: true, message: 'Events received' }
      : { id: 'events', ok: false, message: 'No event received yet', fix: 'Load a page of the site, then check the browser network panel for POST /i/v1/events: 202 = accepted, 401 = unknown or revoked key (the SDK stops sending), 403 = origin, 429 = too many requests (the SDK retries later); ad blockers can block the request (serve the SDK from your own domain).' });
    return { ok: checks.every((c) => c.ok), checks };
  }

  // ---------- consent (FR-CMP-05/08, SEC-18) ----------
  /** The latest published consent config, banner switched on or off: its settings also rule the measurement without a banner. */
  private publishedConsent(p: ProjectCtx): Promise<ConsentConfig | null> {
    return this.consentConfigs.get(p.id, () => this.prisma.withOrg(p.orgId, (tx) => tx.consentConfig.findFirst({
      where: { projectId: p.id, publishedAt: { not: null } }, orderBy: { version: 'desc' },
    })));
  }

  /** The banner the SDK shows, or null when none is published or the published one is switched off. */
  private async consentConfig(p: ProjectCtx): Promise<ConsentConfig | null> {
    const row = await this.publishedConsent(p);
    return row && (row.settings as { enabled?: boolean } | null)?.enabled !== false ? row : null;
  }

  private async policy(p: ProjectCtx): Promise<ConsentPolicy | null> {
    const cfg = await this.consentConfig(p);
    return cfg && { version: cfg.version, validityDays: Number((cfg.settings as { validity_days?: number }).validity_days ?? 180) };
  }

  private consentLog(p: ProjectCtx, consentId: string): Promise<ConsentLogLite | null> {
    return this.consentLogs.get(`${p.id}|${consentId}`, async () => {
      const row = await this.prisma.withOrg(p.orgId, (tx) => tx.consentLog.findFirst({
        where: { projectId: p.id, consentId }, orderBy: { ts: 'desc' }, select: { choices: true, ts: true, policyVersion: true },
      }));
      return row && { choices: row.choices as ConsentLogLite['choices'], ts: row.ts, policyVersion: row.policyVersion };
    });
  }

  async allows(p: ProjectCtx, category: ConsentCategory, state: ConsentState | undefined): Promise<boolean> {
    if (state?.categories?.[category] !== true) return false;
    const policy = await this.policy(p);
    const log = policy && typeof state.id === 'string' && state.id.length <= 100 && isStorableText(state.id) ? await this.consentLog(p, state.id) : null;
    return consentAllows(category, state, policy, log);
  }

  /**
   * Every receipt is a stored row (kept for the legal retention period, so none can be skipped once accepted) and none counts in
   * the plan's usage: the writes are bounded by rate instead. A visitor needs a handful of receipts; the budgets are far above what
   * a busy site's banner produces. A refused receipt is not lost: the SDKs keep it and send it again (429 is retried).
   *
   * Project-wide limits on stored receipts, charged only once the per-IP check passed and the receipt is fully validated.
   * A receipt for a consent id the project has not stored before uses the narrow budget, so a flood of new ids cannot fill the table.
   * A change for a known consent id skips it; it meets the project-wide backstop, then the budget of its own consent id (a burst of 5,
   * then one every 10 seconds). A withdrawal that takes back a stored grant meets none of them (see recordConsent). Beyond a limit the answer is a
   * 429 (the SDKs keep the receipt and retry).
   */
  private consentProjectGuard(p: ProjectCtx, knownConsentId: boolean) {
    if (!knownConsentId) {
      const wait = this.consentLimiter.take(`project:${p.id}`, CONSENT_PROJECT_RPS, CONSENT_PROJECT_RPS * 4);
      if (wait) throw new TooManyRequestsException(wait);
    }
    const wait = this.consentLimiter.take(`backstop:${p.id}`, CONSENT_BACKSTOP_RPS, CONSENT_BACKSTOP_RPS * 4);
    if (wait) throw new TooManyRequestsException(wait);
  }

  async recordConsent(p: ProjectCtx, body: unknown, ip: string | undefined) {
    const r = parseConsentReceipt(body);
    // Over the per-IP limit only a withdrawal goes on, under its own per-IP read budget, and only to be stored if it takes back a
    // stored grant (below): checked against the database, not the cache of this instance.
    const ipWait = this.consentLimiter.take(`ip:${ipBucket(ip)}`, CONSENT_IP_RPS, CONSENT_IP_RPS * 5);
    if (ipWait && (r.source !== 'withdraw' || this.consentLimiter.take(`withdraw-ip:${ipBucket(ip)}`, CONSENT_WITHDRAW_IP_RPS, CONSENT_WITHDRAW_IP_RPS * 5))) {
      throw new TooManyRequestsException(ipWait);
    }
    // A receipt can only cite a published policy version: an inflated number would satisfy every future re-consent.
    const policy = await this.policy(p);
    if (policy && r.policyVersion > policy.version) throw new BadRequestException('policy_version is newer than the published policy');
    const row = await this.prisma.withOrg(p.orgId, async (tx) => {
      // One receipt of a consent id at a time, on every instance: the newest row read below is still the newest when this one is stored.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.consent:${p.id}|${r.consentId}`}))`;
      const newest = await tx.consentLog.findFirst({
        where: { projectId: p.id, consentId: r.consentId }, orderBy: { ts: 'desc' }, select: { id: true, ts: true, policyVersion: true, source: true, choices: true },
      });
      const prev = newest?.choices as ConsentChoices | undefined;
      // A withdrawal can keep what the previous receipt granted, never add a grant.
      const choices = r.source === 'withdraw' ? withdrawChoices(r.choices, prev) : r.choices;
      // A repeat of the newest row (a retry, a double click) is answered with that row.
      if (newest && Date.now() - newest.ts.getTime() < CONSENT_DEDUP_MS && newest.policyVersion === r.policyVersion && newest.source === r.source && sameChoices(newest.choices, choices)) {
        return newest;
      }
      // A withdrawal that takes back a stored grant is always stored: refusing it would leave the grant valid. It meets no other limit,
      // and needs no other: it cannot grant (withdrawChoices), each one turns off at least one granted category, and grants are limited.
      // Only a withdrawal: another receipt could turn one category off and another on, for ever.
      if (!(r.source === 'withdraw' && takesBack(prev, choices))) {
        if (ipWait) throw new TooManyRequestsException(ipWait);
        this.consentProjectGuard(p, !!newest);
        if (newest || r.source === 'withdraw') {
          const idWait = this.consentLimiter.take(`id:${p.id}|${r.consentId}`, CONSENT_ID_RPS, CONSENT_ID_BURST);
          // Over budget while the newest stored row is already a withdrawal: the receipt is a repeat.
          if (idWait && r.source === 'withdraw' && newest?.source === 'withdraw') return newest;
          if (idWait) throw new TooManyRequestsException(idWait);
        }
      }
      return tx.consentLog.create({ data: { projectId: p.id, organizationId: p.orgId, consentId: r.consentId, policyVersion: r.policyVersion, choices, source: r.source, country: this.geo.country(ip) } });
    });
    this.consentLogs.set(`${p.id}|${r.consentId}`, { choices: row.choices as ConsentLogLite['choices'], ts: row.ts, policyVersion: row.policyVersion });
    return { id: row.id };
  }

  // ---------- events ----------
  async ingestEvents(p: ProjectCtx, batch: ReturnType<typeof parseBatch>, req: Request) {
    // Beyond the quota, a batch goes on only on credits, and then counts as extra usage (converted into points by CreditsService).
    const extra = await this.usage.overQuota(p.orgId, 'events', p.limits);
    if (extra && !p.credits) throw new TooManyRequestsException(3600, 'Monthly event quota reached');
    const identified = (e: CleanEvent) => e.identified === true || e.event === '$identify';
    // FR-CMP-08: identified events (and $identify traits) need personalization consent, else they are dropped.
    const allowId = batch.events.some(identified) && (await this.allows(p, 'personalization', batch.consent));
    const kept = batch.events.filter((e) => allowId || !identified(e));

    const country = this.geo.country(req.ip); // the IP itself is never stored (SEC-04)
    const ua = typeof req.headers['user-agent'] === 'string' ? parseUA(req.headers['user-agent']) : {};
    enrichEvents(kept, ua, country);
    // Strict exempt measurement: events the SDK marked, and with exempt measurement on, every event of a visitor who has not accepted
    // analytics. With the banner switched off nobody can have accepted (and the client's claim is not checked then): all of them.
    // The mark can only narrow, never widen. Other event types, and identified events, are dropped and counted as rejected.
    // What the operator's own server declares (an invoice paid) is not measured on a visitor: it is left as it is.
    const published = await this.publishedConsent(p);
    const strictAll = exemptOn(published) && (!(await this.consentConfig(p)) || !(await this.allows(p, 'analytics', batch.consent)));
    const device = typeof req.headers.origin === 'string' || batch.consent !== undefined;
    const accepted = kept.filter((e) => !((strictAll && (device || fromDevice(e))) || e.props?.$strict === true) || narrowStrict(e));
    const rejected = batch.rejected + batch.events.length - accepted.length;

    const inserted = accepted.length ? await this.prisma.withOrg(p.orgId, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
        SELECT ${p.id}::uuid, ${p.orgId}::uuid, e.id, e.ts, e.name, e.distinct_id, e.session_id, e.env, e.props::jsonb
        FROM unnest(${accepted.map((e) => e.id)}::uuid[], ${accepted.map((e) => iso(e.at))}::timestamptz[], ${accepted.map((e) => e.event)}::text[],
                    ${accepted.map((e) => e.distinct_id)}::text[], ${accepted.map((e) => e.session_id ?? null)}::text[],
                    ${accepted.map((e) => e.environment ?? p.environmentDefault)}::text[], ${accepted.map((e) => JSON.stringify(e.props))}::text[],
                    ${accepted.map((e) => e.clamped === true)}::boolean[])
             AS e(id, ts, name, distinct_id, session_id, env, props, clamped)
        -- a clamped (or clock-corrected) ts differs on each retry: dedupe those on the id (distinct_id + ts hit an index)
        WHERE NOT (e.clamped AND EXISTS (SELECT 1 FROM events x WHERE x.project_id = ${p.id}::uuid AND x.distinct_id = e.distinct_id
                                         AND x.ts >= now() - interval '24 hours' AND x.id = e.id))
        ON CONFLICT DO NOTHING
        RETURNING id`;
      const ids = new Set(rows.map((r) => r.id));
      // Side tables only see events stored for the first time, so retries never double-count (FR-COL-07).
      const news = firstStored(accepted, ids);
      await this.upsertSessions(tx, p, news, country);
      await this.upsertPersons(tx, p, news.filter(identified));
      await this.linkIdentities(tx, p, news.filter((e) => e.event === '$identify' && e.anonymous_id && e.anonymous_id !== e.distinct_id));
      await this.upsertIssues(tx, p, news.filter((e) => e.event === '$error') as (CleanEvent & { issue: string })[]);
      return news.length;
    }) : 0;

    const duplicates = accepted.length - inserted;
    this.usage.add(p.orgId, 'events', inserted);
    if (extra) this.usage.add(p.orgId, 'credit_events', inserted);
    this.metrics.ingestEvents.inc({ result: 'accepted' }, inserted);
    if (duplicates) this.metrics.ingestEvents.inc({ result: 'duplicate' }, duplicates);
    if (rejected) this.metrics.ingestEvents.inc({ result: 'rejected' }, rejected);
    return { accepted: inserted, duplicates, rejected };
  }

  private async upsertSessions(tx: Tx, p: ProjectCtx, events: CleanEvent[], country?: string) {
    type Agg = { id: string; did: string; env: string; st: Date; en: Date; url: string | null; urlAt: number; platform?: string; os?: string; appv?: string; errors: number; rage: number; dead: number; ec: number; rs?: string; rsAt?: Date };
    const by = new Map<string, Agg>();
    const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 2000) : undefined);
    for (const e of events) {
      if (!e.session_id) continue;
      const a = by.get(e.session_id) ?? { id: e.session_id, did: e.distinct_id, env: e.environment ?? p.environmentDefault, st: e.at, en: e.at, url: null, urlAt: Infinity, errors: 0, rage: 0, dead: 0, ec: 0 };
      if (e.at < a.st) a.st = e.at;
      if (e.at >= a.en) { a.en = e.at; a.did = e.distinct_id; }
      const entry = s(e.props!.url) ?? s(e.props!.screen);
      if ((e.event === '$pageview' || e.event === '$screen') && entry && e.at.getTime() < a.urlAt) { a.url = entry; a.urlAt = e.at.getTime(); }
      a.platform ??= s(e.props!.platform); a.os ??= s(e.props!.os); a.appv ??= s(e.props!.app_version);
      const rs = e.props!.$replay;
      if (isReplayState(rs) && (!a.rsAt || e.at >= a.rsAt)) { a.rs = rs; a.rsAt = e.at; } // the newest value of the batch
      if (e.event === '$error') a.errors++;
      else if (e.event === '$rageclick') a.rage++;
      else if (e.event === '$deadclick') a.dead++;
      else if (e.event === '$errorclick') a.ec++;
      by.set(e.session_id, a);
    }
    if (!by.size) return;
    const xs = [...by.values()].sort((a, b) => byKey(a.id, b.id));
    await tx.$executeRaw`
      INSERT INTO sessions (project_id, organization_id, id, distinct_id, environment, started_at, ended_at, duration_ms, entry_url, platform, os, app_version, country, error_count,
                            rage_clicks, dead_clicks, error_clicks, frustration_score, replay_state, replay_state_at)
      SELECT ${p.id}::uuid, ${p.orgId}::uuid, s.id, s.did, s.env, s.st, s.en, LEAST(extract(epoch FROM s.en - s.st) * 1000, 2147483647)::int,
             s.url, s.platform, s.os, s.appv, ${country ?? null}::text, s.errors, s.rage, s.dead, s.ec,
             ${FRUSTRATION_SQL(Prisma.sql`s.rage`, Prisma.sql`s.dead`, Prisma.sql`s.ec`, Prisma.sql`s.errors`)}, s.rs, s.rs_at
      FROM unnest(${xs.map((x) => x.id)}::text[], ${xs.map((x) => x.did)}::text[], ${xs.map((x) => x.env)}::text[],
                  ${xs.map((x) => iso(x.st))}::timestamptz[], ${xs.map((x) => iso(x.en))}::timestamptz[], ${xs.map((x) => x.url)}::text[],
                  ${xs.map((x) => x.platform ?? null)}::text[], ${xs.map((x) => x.os ?? null)}::text[], ${xs.map((x) => x.appv ?? null)}::text[],
                  ${xs.map((x) => x.errors)}::int[], ${xs.map((x) => x.rage)}::int[], ${xs.map((x) => x.dead)}::int[], ${xs.map((x) => x.ec)}::int[],
                  ${xs.map((x) => x.rs ?? null)}::text[], ${xs.map((x) => (x.rsAt ? iso(x.rsAt) : null))}::timestamptz[])
             AS s(id, did, env, st, en, url, platform, os, appv, errors, rage, dead, ec, rs, rs_at)
      ON CONFLICT (project_id, id) DO UPDATE SET
        distinct_id = CASE WHEN EXCLUDED.ended_at >= sessions.ended_at THEN EXCLUDED.distinct_id ELSE sessions.distinct_id END,
        entry_url = CASE WHEN EXCLUDED.started_at < sessions.started_at THEN COALESCE(EXCLUDED.entry_url, sessions.entry_url)
                         ELSE COALESCE(sessions.entry_url, EXCLUDED.entry_url) END,
        started_at = LEAST(sessions.started_at, EXCLUDED.started_at),
        ended_at = GREATEST(sessions.ended_at, EXCLUDED.ended_at),
        duration_ms = LEAST(extract(epoch FROM GREATEST(sessions.ended_at, EXCLUDED.ended_at) - LEAST(sessions.started_at, EXCLUDED.started_at)) * 1000, 2147483647)::int,
        platform = COALESCE(sessions.platform, EXCLUDED.platform),
        os = COALESCE(sessions.os, EXCLUDED.os),
        app_version = COALESCE(sessions.app_version, EXCLUDED.app_version),
        country = COALESCE(sessions.country, EXCLUDED.country),
        error_count = sessions.error_count + EXCLUDED.error_count,
        rage_clicks = sessions.rage_clicks + EXCLUDED.rage_clicks,
        dead_clicks = sessions.dead_clicks + EXCLUDED.dead_clicks,
        error_clicks = sessions.error_clicks + EXCLUDED.error_clicks,
        -- the value carried by the newest event wins: a batch retried late (offline queue) cannot bring back an older one
        replay_state = CASE WHEN EXCLUDED.replay_state IS NOT NULL AND (sessions.replay_state_at IS NULL OR EXCLUDED.replay_state_at >= sessions.replay_state_at)
                            THEN EXCLUDED.replay_state ELSE sessions.replay_state END,
        replay_state_at = CASE WHEN EXCLUDED.replay_state IS NOT NULL AND (sessions.replay_state_at IS NULL OR EXCLUDED.replay_state_at >= sessions.replay_state_at)
                               THEN EXCLUDED.replay_state_at ELSE sessions.replay_state_at END,
        frustration_score = ${FRUSTRATION_SQL(
          Prisma.sql`sessions.rage_clicks + EXCLUDED.rage_clicks`, Prisma.sql`sessions.dead_clicks + EXCLUDED.dead_clicks`,
          Prisma.sql`sessions.error_clicks + EXCLUDED.error_clicks`, Prisma.sql`sessions.error_count + EXCLUDED.error_count`)}`;
  }

  private async upsertPersons(tx: Tx, p: ProjectCtx, events: CleanEvent[]) {
    const by = new Map<string, { traits: Record<string, unknown>; f: Date; l: Date }>();
    for (const e of events) {
      const a = by.get(e.distinct_id) ?? { traits: {}, f: e.at, l: e.at };
      if (e.event === '$identify' && e.traits) Object.assign(a.traits, e.traits);
      if (e.at < a.f) a.f = e.at;
      if (e.at > a.l) a.l = e.at;
      by.set(e.distinct_id, a);
    }
    if (!by.size) return;
    const xs = [...by.entries()].sort(([a], [b]) => byKey(a, b));
    await tx.$executeRaw`
      INSERT INTO persons (project_id, organization_id, distinct_id, traits, first_seen, last_seen)
      SELECT ${p.id}::uuid, ${p.orgId}::uuid, x.d, x.t::jsonb, x.f, x.l
      FROM unnest(${xs.map(([d]) => d)}::text[], ${xs.map(([, a]) => JSON.stringify(a.traits))}::text[],
                  ${xs.map(([, a]) => iso(a.f))}::timestamptz[], ${xs.map(([, a]) => iso(a.l))}::timestamptz[]) AS x(d, t, f, l)
      ON CONFLICT (project_id, distinct_id) DO UPDATE SET
        traits = persons.traits || EXCLUDED.traits,
        first_seen = LEAST(persons.first_seen, EXCLUDED.first_seen),
        last_seen = GREATEST(persons.last_seen, EXCLUDED.last_seen)`;
  }

  /** $identify → identity_links (FR-ADV-01); the first link of an anonymous id wins. */
  private async linkIdentities(tx: Tx, p: ProjectCtx, events: CleanEvent[]) {
    if (!events.length) return;
    await tx.$executeRaw`
      INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id)
      SELECT ${p.id}::uuid, ${p.orgId}::uuid, x.a, x.d FROM unnest(${events.map((e) => e.anonymous_id!)}::text[], ${events.map((e) => e.distinct_id)}::text[]) AS x(a, d)
      ON CONFLICT DO NOTHING`;
  }

  /** $error → issues grouped by fingerprint; a resolved issue that happens again on a newer version becomes "regressed" (never on an unversioned event). */
  private async upsertIssues(tx: Tx, p: ProjectCtx, events: (CleanEvent & { issue: string })[]) {
    const by = new Map<string, { t: string; f: Date; l: Date; c: number; v: string | null }>();
    for (const e of events) {
      const fp = e.props!.fingerprint as string;
      const v = [e.props!.release, e.props!.app_version].find((x): x is string => typeof x === 'string' && x.length > 0)?.slice(0, 100) ?? null;
      const a = by.get(fp) ?? { t: e.issue, f: e.at, l: e.at, c: 0, v: null };
      if (e.at < a.f) a.f = e.at;
      if (e.at >= a.l) { a.l = e.at; if (v) a.v = v; }
      a.c++;
      by.set(fp, a);
    }
    if (!by.size) return;
    const xs = [...by.entries()].sort(([a], [b]) => byKey(a, b));
    await tx.$executeRaw`
      INSERT INTO issues (project_id, organization_id, fingerprint, title, first_seen, last_seen, count, last_version, versions)
      SELECT ${p.id}::uuid, ${p.orgId}::uuid, x.fp, x.t, x.f, x.l, x.c, x.v, CASE WHEN x.v IS NULL THEN '{}'::text[] ELSE ARRAY[x.v] END
      FROM unnest(${xs.map(([fp]) => fp)}::text[], ${xs.map(([, a]) => a.t)}::text[], ${xs.map(([, a]) => iso(a.f))}::timestamptz[],
                  ${xs.map(([, a]) => iso(a.l))}::timestamptz[], ${xs.map(([, a]) => a.c)}::bigint[], ${xs.map(([, a]) => a.v)}::text[]) AS x(fp, t, f, l, c, v)
      ON CONFLICT (project_id, fingerprint) DO UPDATE SET
        first_seen = LEAST(issues.first_seen, EXCLUDED.first_seen),
        last_seen = GREATEST(issues.last_seen, EXCLUDED.last_seen),
        count = issues.count + EXCLUDED.count,
        last_version = CASE WHEN EXCLUDED.last_seen >= issues.last_seen AND EXCLUDED.last_version IS NOT NULL THEN EXCLUDED.last_version ELSE issues.last_version END,
        versions = CASE WHEN EXCLUDED.versions <@ issues.versions THEN issues.versions
                        ELSE (SELECT (array_agg(DISTINCT v))[1:50] FROM unnest(issues.versions || EXCLUDED.versions) v) END,
        -- Regression only on a versioned occurrence: an event without release/app_version cannot be placed relative to the fix,
        -- and a resolution without version has no timestamp to compare to (no resolved_at column), so an unversioned event
        -- (often a late retry of an old client) would reopen the issue at once. A versioned event reopens an issue resolved
        -- without version (the first known build is the best guess), otherwise only a strictly newer semver triplet does.
        status = CASE WHEN issues.status = 'resolved'
                       AND EXCLUDED.last_version IS NOT NULL
                       AND (issues.resolved_version IS NULL OR st_version_gt(EXCLUDED.last_version, issues.resolved_version))
                      THEN 'regressed' ELSE issues.status END`;
  }

  // ---------- replay chunks (DOM and frames) ----------
  /** Stores one chunk. A refusal of a chunk with a valid session id is also written on the session (`replay_refused`), so the
   *  session page can say why its replay is missing or incomplete. */
  async ingestReplay(p: ProjectCtx, kind: 'dom' | 'frames', sessionId: string, seqRaw: unknown, body: Buffer) {
    if (!SESSION_ID_RE.test(sessionId)) throw new BadRequestException('Invalid session id');
    try {
      return await this.storeReplay(p, kind, sessionId, seqRaw, body);
    } catch (e) {
      // Every 429 of storeReplay is a replay quota (the rate limits answer in gate(), before this), every 403 the switch or the consent.
      const reason: RefusalReason | null = e instanceof PayloadTooLargeException ? 'too_large' : e instanceof TooManyRequestsException ? 'quota'
        : e instanceof ForbiddenException ? (replaySettings(p).enabled === false ? 'disabled' : 'no_consent') : null;
      if (reason) await this.noteRefusal(p, sessionId, reason);
      throw e;
    }
  }

  /**
   * `replay_refused` on the session, written only when the reason differs from the last one this process wrote there (in-memory
   * cache), so the column holds the latest refusal (quota, then no_consent, then quota again ends on quota). A refused visitor's SDK keeps
   * sending chunks, and the quota path is meant to stay free of database writes. Only an existing session row is updated: a refused
   * chunk never creates one (a public key could fill the table, and a visitor who refused consent would be stored). When the row does
   * not exist yet, the next refused chunk tries again. Never fails the request: the refusal itself is the answer.
   */
  private async noteRefusal(p: ProjectCtx, sessionId: string, reason: RefusalReason) {
    const k = `${p.id}|${sessionId}`;
    if (this.refusals.peek(k) === reason) return;
    try {
      const n = await this.prisma.withOrg(p.orgId, (tx) => tx.$executeRaw`
        UPDATE sessions SET replay_refused = ${reason} WHERE project_id = ${p.id}::uuid AND id = ${sessionId}`);
      if (n > 0) this.refusals.set(k, reason);
    } catch (e) {
      this.log.warn(`replay refusal of session ${sessionId} not recorded: ${(e as Error).message}`);
    }
  }

  private async storeReplay(p: ProjectCtx, kind: 'dom' | 'frames', sessionId: string, seqRaw: unknown, body: Buffer) {
    // The same setting the SDK reads from /i/v1/config (remoteConfig): a client that ignores it, or an older one, must not record anyway.
    if (replaySettings(p).enabled === false) throw new ForbiddenException('Replay is disabled for this project');
    const seq = parseSeq(seqRaw);
    if (seq === null) throw new BadRequestException(`X-Seq (or ?seq=) must be an integer from 0 to ${MAX_SEQ}`);
    if (body.length > LIMITS.replayChunkBytes) throw new PayloadTooLargeException();
    // Everything that needs only the URL and the key comes before the body is inflated and parsed (up to MAX_INFLATED of JSON):
    // a retry of a stored chunk, and an org over its storage quota (cached in memory), are answered without reading the body.
    // Consent sits in the body, so it can only be judged after the parse.
    const where = { projectId_sessionId_seq: { projectId: p.id, sessionId, seq } };
    const [existing, anyChunk] = await this.prisma.withOrg(p.orgId, (tx) => Promise.all([
      tx.replayChunk.findUnique({ where, select: { seq: true } }),
      tx.replayChunk.findFirst({ where: { projectId: p.id, sessionId }, select: { seq: true } }),
    ]));
    if (existing) return { duplicate: true };
    // Storage is checked on every chunk, session counts on the first one (below, once the chunk is known to be valid and consented).
    const extraBytes = await this.usage.overQuota(p.orgId, 'replay_bytes', p.limits);
    if (extraBytes && !p.credits) throw new TooManyRequestsException(3600, 'Monthly replay storage quota reached');
    const chunk = await readReplayChunk(body, kind);
    if (!(await this.allows(p, 'replay', chunk.consent as unknown as ConsentState))) throw new ForbiddenException('Replay consent missing'); // FR-CMP-08

    if (!anyChunk) await this.precheckReplayQuotas(p);

    const stored = isGzip(body) ? body : gzipSync(body);
    const digest = sha256(stored);
    // The key carries the content hash: an identical retry rewrites the same bytes, while a concurrent upload of other
    // bytes for the same seq writes its own object and can never replace the one the winning row points to.
    const s3Key = objectKey(p.orgId, p.id, `s/${sessionId}/${seq}-${digest.slice(0, 16)}.json.gz`);
    await this.s3.put(s3Key, stored, 'application/json', 'gzip');
    const now = Date.now();
    const first = new Date(clampTs(Number(chunk.first_ts), now));
    const last = new Date(Math.max(first.getTime(), clampTs(Number(chunk.last_ts), now)));
    const did = chunk.distinct_id;
    const checkpoint = isCheckpoint(kind, seq, chunk);

    let claimed: { orgSessions: number | null } | null;
    try {
      claimed = await this.prisma.withOrg(p.orgId, async (tx) => {
        let isNew = false;
        if (!anyChunk) {
          // First chunk of a session we have not seen. Concurrent first chunks of the SAME session are serialized by a lock on that session
          // (held until commit); the loser then finds the chunk and no longer counts the session as new. Different sessions do not wait for each other.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`sheeptrack.replay-session:${p.id}:${sessionId}`}))`;
          isNew = !(await tx.replayChunk.findFirst({ where: { projectId: p.id, sessionId }, select: { seq: true } }));
        }
        const rows = await tx.$queryRaw<{ seq: number }[]>`
          INSERT INTO replay_chunks (project_id, organization_id, session_id, seq, kind, s3_key, bytes, first_ts, last_ts, sha256, has_full_snapshot)
          VALUES (${p.id}::uuid, ${p.orgId}::uuid, ${sessionId}, ${seq}, ${kind}, ${s3Key}, ${stored.length}, ${iso(first)}::timestamptz, ${iso(last)}::timestamptz, ${digest}, ${checkpoint})
          ON CONFLICT DO NOTHING RETURNING seq`;
        if (!rows.length) return null;
        await tx.$executeRaw`
          INSERT INTO sessions (project_id, organization_id, id, distinct_id, environment, started_at, ended_at, duration_ms, has_replay, bytes)
          VALUES (${p.id}::uuid, ${p.orgId}::uuid, ${sessionId}, ${did}, ${p.environmentDefault}, ${iso(first)}::timestamptz, ${iso(last)}::timestamptz,
                  ${Math.min(last.getTime() - first.getTime(), 2147483647)}, true, ${stored.length})
          ON CONFLICT (project_id, id) DO UPDATE SET
            has_replay = true,
            bytes = sessions.bytes + EXCLUDED.bytes,
            started_at = LEAST(sessions.started_at, EXCLUDED.started_at),
            ended_at = GREATEST(sessions.ended_at, EXCLUDED.ended_at),
            duration_ms = LEAST(extract(epoch FROM GREATEST(sessions.ended_at, EXCLUDED.ended_at) - LEAST(sessions.started_at, EXCLUDED.started_at)) * 1000, 2147483647)::int`;
        // The quotas are durable counters bumped with a conditional upsert: the row lock makes the check and the increment one step, so any number
        // of concurrent new sessions can never go past a limit. Last statement of the transaction, to hold the counter rows as briefly as possible.
        return { orgSessions: isNew ? await this.claimReplaySession(p, tx) : null };
      });
    } catch (e) {
      if (e instanceof TooManyRequestsException) await this.dropUnreferencedObject(p, s3Key); // refused after the upload: nothing points to the object
      throw e;
    }
    if (claimed === null) {
      await this.dropLosingObject(p, where, s3Key);
      return { duplicate: true };
    }
    this.countReplay(p, stored.length, extraBytes, claimed.orgSessions);
    return { stored: true };
  }

  /** Usage of a stored chunk: its bytes (extra usage too when over the storage quota), and the session count when it opened a session. */
  private countReplay(p: ProjectCtx, bytes: number, extraBytes: boolean, orgSessions: number | null) {
    this.usage.add(p.orgId, 'replay_bytes', bytes);
    if (extraBytes) this.usage.add(p.orgId, 'credit_replay_bytes', bytes);
    if (orgSessions !== null) {
      this.usage.observe(p.orgId, 'replay_sessions', orgSessions);
      // A session counted past the quota (only possible on credits, see claimReplaySession) is extra usage.
      const max = p.limits.replay_sessions_per_month;
      if (max !== undefined && max !== null && orgSessions > max) this.usage.add(p.orgId, 'credit_replay_sessions', 1);
    }
    this.metrics.replayBytes.inc(bytes);
  }

  /** A concurrent upload won this seq: our object is unreferenced unless it is the same content (same key). Best effort,
   *  the bucket reconciliation removes it later if this delete fails. */
  private async dropLosingObject(p: ProjectCtx, where: { projectId_sessionId_seq: { projectId: string; sessionId: string; seq: number } }, s3Key: string) {
    try {
      const winner = await this.prisma.withOrg(p.orgId, (tx) => tx.replayChunk.findUnique({ where, select: { s3Key: true } }));
      if (winner && winner.s3Key !== s3Key) await this.s3.deleteKeys([s3Key]);
    } catch (e) {
      this.log.warn(`Unreferenced replay object ${s3Key} left for reconciliation: ${(e as Error).message}`);
    }
  }

  /** Cheap refusal before the upload, from the durable counters. The authoritative check is claimReplaySession, inside the storing transaction. */
  private async precheckReplayQuotas(p: ProjectCtx) {
    if (!p.credits && await this.usage.overQuota(p.orgId, 'replay_sessions', p.limits)) throw new TooManyRequestsException(3600, 'Monthly replay quota reached');
    if (p.replayQuotaMonth === null) return;
    const period = usagePeriod();
    const row = await this.prisma.withOrg(p.orgId, (tx) => tx.projectUsage.findUnique({ where: { projectId_period_metric: { projectId: p.id, period, metric: 'replay_sessions' } } }));
    if (Number(row?.value ?? 0) >= p.replayQuotaMonth) throw new TooManyRequestsException(3600, 'Project replay quota reached');
  }

  /**
   * Counts a new replay session against the org plan (FR-ORG-06) and the project monthly quota (FR-PRJ-09), in the transaction that stores its first chunk.
   * Returns the org counter after the increment. Throws 429 (the transaction rolls back, so neither counter moves) when a limit is reached.
   */
  private async claimReplaySession(p: ProjectCtx, tx: Tx): Promise<number> {
    const period = usagePeriod();
    const UNLIMITED = Number.MAX_SAFE_INTEGER;
    // On credits the plan quota is not a cap (sessions past it are extra usage); the project's own quota below always is.
    const orgMax = p.credits ? UNLIMITED : p.limits.replay_sessions_per_month ?? UNLIMITED;
    if (orgMax <= 0) throw new TooManyRequestsException(3600, 'Monthly replay quota reached');
    const org = await tx.$queryRaw<{ value: bigint }[]>`
      INSERT INTO org_usage (organization_id, period, metric, value) VALUES (${p.orgId}::uuid, ${period}, 'replay_sessions', 1)
      ON CONFLICT (organization_id, period, metric) DO UPDATE SET value = org_usage.value + 1 WHERE org_usage.value < ${orgMax}::bigint
      RETURNING value`;
    if (!org.length) throw new TooManyRequestsException(3600, 'Monthly replay quota reached');
    const projectMax = p.replayQuotaMonth ?? UNLIMITED;
    if (projectMax <= 0) throw new TooManyRequestsException(3600, 'Project replay quota reached');
    const project = await tx.$queryRaw<{ value: bigint }[]>`
      INSERT INTO project_usage (project_id, organization_id, period, metric, value) VALUES (${p.id}::uuid, ${p.orgId}::uuid, ${period}, 'replay_sessions', 1)
      ON CONFLICT (project_id, period, metric) DO UPDATE SET value = project_usage.value + 1 WHERE project_usage.value < ${projectMax}::bigint
      RETURNING value`;
    if (!project.length) throw new TooManyRequestsException(3600, 'Project replay quota reached');
    return Number(org[0].value);
  }

  /** Deletes an uploaded object no chunk row points to (best effort: the bucket reconciliation removes it later if this fails). */
  private async dropUnreferencedObject(p: ProjectCtx, s3Key: string) {
    try {
      const used = await this.prisma.withOrg(p.orgId, (tx) => tx.replayChunk.findFirst({ where: { projectId: p.id, s3Key }, select: { seq: true } }));
      if (!used) await this.s3.deleteKeys([s3Key]);
    } catch (e) {
      this.log.warn(`Unreferenced replay object ${s3Key} left for reconciliation: ${(e as Error).message}`);
    }
  }

  // ---------- remote config & flags ----------
  async remoteConfig(p: ProjectCtx): Promise<RemoteConfig> {
    const replay = replaySettings(p);
    const row = await this.publishedConsent(p);
    const st = (row?.settings ?? {}) as Partial<NonNullable<RemoteConfig['consent']>> & { enabled?: boolean };
    const cfg = row && st.enabled !== false ? row : null;
    const measurement = { exempt_analytics: st.exempt_analytics ?? false, respect_gpc: st.respect_gpc ?? true, validity_days: st.validity_days ?? 180 };
    return {
      project_id: p.id,
      environment_default: p.environmentDefault,
      sampling: { events: p.eventSampleRate, sessions: p.sessionSampleRate },
      replay: {
        enabled: replay.enabled ?? true,
        sample_rate: p.replaySampleRate,
        triggers: replay.triggers,
        mask: { all_inputs: true, block_selector: '[data-pt-block]', ignore_url_params: [], ...replay.mask },
        wifi_only: replay.wifi_only,
        console: consoleLevels(replay.console),
        canvas: replay.canvas === true,
        cross_origin_iframes: replay.cross_origin_iframes === true,
        iframe_parent_origins: Array.isArray(replay.iframe_parent_origins) ? replay.iframe_parent_origins.filter((o): o is string => typeof o === 'string') : [],
      },
      consent: cfg && {
        enabled: true,
        version: cfg.version,
        ...measurement,
        regions: st.regions ?? 'eu',
        categories: cfg.categories as NonNullable<RemoteConfig['consent']>['categories'],
        texts: servedTexts(cfg.texts, measurement, replay.mask?.all_inputs !== false) as NonNullable<RemoteConfig['consent']>['texts'],
        style: st.style ?? {},
      },
      // A project without a banner (none published, or switched off): its own settings, for the measurement without a banner.
      ...(!cfg && row && { measurement }),
      flags_etag: (await this.flagSet(p, p.environmentDefault)).etag,
    };
  }

  flagSet(p: ProjectCtx, env: 'prod' | 'dev') {
    return this.flagSets.get(`${p.id}|${env}`, async () => {
      const rows = await this.prisma.withOrg(p.orgId, (tx) => tx.featureFlag.findMany({ where: { projectId: p.id, environment: env }, orderBy: { key: 'asc' } }));
      const active = effectiveActive(rows); // dependent flags (FR-FLG-13)
      const all = rows.map((r) => toFlagDefinition(r, active.get(r.key)));
      const pub = all.filter((f) => !isServerOnly(f));
      return { all, pub, etag: `"${sha256(JSON.stringify(pub)).slice(0, 20)}"` };
    });
  }

  /**
   * Cohort-membership oracle guard: the public key is public, so anyone could probe "is X in cohort Y" through flag results.
   * Dedicated and stricter limits than the rest of /i/v1 (per IP, per key, per probed distinct_id).
   */
  private flagsThrottle(p: ProjectCtx, distinctId: string, ip: string | undefined) {
    const wait = Math.max(
      this.flagsLimiter.take(`ip:${ipBucket(ip)}`, FLAGS_IP_RPS, FLAGS_IP_RPS * 10),
      this.flagsLimiter.take(`key:${p.id}`, FLAGS_KEY_RPS, FLAGS_KEY_RPS * 2),
      this.flagsLimiter.take(`did:${p.id}:${distinctId}`, 1, 10),
    );
    if (wait) throw new TooManyRequestsException(wait);
  }

  /**
   * POST /i/v1/flags: the project's ACTIVE flags (server_only included), cohorts resolved here. Inactive flags are neither
   * evaluated nor returned. A cohort that does not exist simply has no members: the answer is the same as for an empty one.
   * Stored traits win over request properties; ids and e-mail never come from the request (flagProps).
   */
  async evaluateFlags(p: ProjectCtx, body: unknown, ip: string | undefined): Promise<FlagsResponse> {
    if (!isObject(body) || typeof body.distinct_id !== 'string' || !isId(body.distinct_id)) throw new BadRequestException('distinct_id required');
    this.flagsThrottle(p, body.distinct_id, ip);
    if (body.properties !== undefined && !isObject(body.properties)) throw new BadRequestException('properties must be an object');
    const env = body.environment === 'dev' ? 'dev' : body.environment === 'prod' ? 'prod' : p.environmentDefault;
    const distinctId = body.distinct_id;
    const all = (await this.flagSet(p, env)).all.filter((f) => f.active);
    const ids = cohortIds(all).filter((id) => UUID_RE.test(id));
    const { traits, memberOf } = await this.cohorts.flagContext(p.orgId, p.id, distinctId, ids);
    const props = flagProps(body.properties as Record<string, unknown> | undefined, traits, distinctId, this.geo.country(ip));
    // fromEntries defines own properties: a flag keyed `__proto__` is an entry like any other, not an assignment to the prototype.
    const flags: FlagsResponse['flags'] = Object.fromEntries(all.map((f) => {
      const r = resolveCohorts(f, memberOf);
      return [f.key, evaluateFlag(r.flag, distinctId, { ...props, ...r.props })] as const;
    }));
    this.usage.add(p.orgId, 'flag_evaluations', all.length);
    return { flags };
  }
}
