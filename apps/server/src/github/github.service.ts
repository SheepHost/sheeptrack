import { BadGatewayException, BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { UUID_RE } from '../auth/auth.guard.js';
import { config } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { decrypt, encrypt, randomToken } from '../core/crypto.js';
import { runLocked } from '../core/lock.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { resolvedVersionFor } from '../issues/issues.service.js';
import { SourcemapsService } from '../sourcemaps/sourcemaps.service.js';
import { GithubClient, GithubError, REPO_RE, type GithubBlameCommit, type GithubIssue } from './github.client.js';
import { buildIssue, issueMarker, LABEL, normalizeSourceRoot, parseWebhookBody, releaseAnnotation, stateComment, suspectTarget, verifyGithubSignature, wantedState } from './github.lib.js';
import type { GithubSettingsDto } from './dto.js';

/** A claim older than this is taken over (the process that made it is presumed dead: R12). */
const STALE_CLAIM = '5 minutes';
/** Bad token, missing permission or repo gone: the job leaves the project alone this long (R8). */
const AUTH_PAUSE_MS = 10 * 60_000;
const AUTO_PER_RUN = 10;
const SYNC_PER_RUN = 20;
const RELEASES_ON_CONNECT = 20;
/** Releases asked for on connect: drafts come in the same list, so more than kept to still find 20 published ones. */
const RELEASES_FETCHED = 50;
const WEBHOOK_ACTOR = 'github:webhook';
/** A blame answer is kept this long; "no answer" (file or ref missing) only briefly, since the tag or the file may show up later. */
const BLAME_TTL_MS = 7 * 24 * 3600_000;
const BLAME_MISS_TTL_MS = 10 * 60_000;

/** Why no suspect commit is shown (the page shows nothing, or a short hint for `paused`). */
export type SuspectReason = 'not_linked' | 'no_release' | 'no_frame' | 'not_found' | 'paused' | 'unavailable';
export interface SuspectCommit { sha: string; authorLogin: string | null; message: string; committedAt: string | null; url: string }
export interface SuspectResult {
  commit: SuspectCommit | null;
  reason: SuspectReason | null;
  /** What was blamed: the file (with the source folder) and line of the top in-app frame, at the release ref. */
  frame: { path: string; line: number; ref: string } | null;
  pausedUntil?: Date | null;
}

type LinkedProject = { id: string; organizationId: string; githubRepo: string | null; githubRepoId: bigint | null; githubAutoIssues: boolean; githubAutoThreshold: number; githubAutoSince: Date | null };
const projectSelect = { id: true, organizationId: true, githubRepo: true, githubRepoId: true, githubAutoIssues: true, githubAutoThreshold: true, githubAutoSince: true } as const;

/** What an admin reads about the failure, by GitHub status. */
function explain(e: GithubError): string {
  if (e.rateLimited) return `GitHub rate limit reached: retrying after ${e.resetAt?.toISOString() ?? 'a minute'}`;
  switch (e.status) {
    case 0: return e.message;
    case 401: return 'GitHub refused the token: it is invalid, expired or revoked';
    case 403: return `The token lacks a permission on this repository (needs Issues: read and write, Contents: read): ${e.message}`;
    case 404: return 'Repository not found, or not visible to this token';
    default: return `GitHub answered ${e.status}: ${e.message}`;
  }
}

@Injectable()
export class GithubService {
  private readonly log = new Logger('Github');
  private running = false;
  /** Blame lookups running now, by project, ref, file and line: ten people opening the same error make one GitHub call. */
  private readonly blames = new Map<string, Promise<Omit<SuspectResult, 'frame'>>>();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly maps: SourcemapsService) {}

  webhookUrl(projectId: string) { return `${config.publicUrl}/api/v1/github/webhook/${projectId}`; }

  // ---------- settings (admin) ----------

  /**
   * Settings of the link; the webhook secret is returned (admins only reach this route), the token never is. Not to a support
   * session: it is read-only and time-boxed, and the secret would let it forge deliveries after the grant ends.
   */
  async settings(t: TenantStore, projectId: string) {
    const orgId = t.orgId!;
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const link = await this.prisma.withOrg(orgId, (tx) => tx.githubLink.findUnique({ where: { projectId } }));
    const linked = !!(p.githubRepo && link);
    return {
      repo: linked ? p.githubRepo : null, htmlUrl: linked ? p.githubHtmlUrl : null, private: link?.repoPrivate ?? null,
      tokenHint: link?.tokenHint ?? null, webhookUrl: this.webhookUrl(projectId), webhookSecret: link && !t.principal?.support ? decrypt(link.webhookSecretEnc) : null,
      sourceRoot: p.githubSourceRoot, tagPrefix: p.githubTagPrefix, autoIssues: p.githubAutoIssues, autoThreshold: p.githubAutoThreshold, autoSince: p.githubAutoSince,
      lastError: link?.lastError ?? null, pausedUntil: link?.pausedUntil ?? null, lastWebhookAt: link?.lastWebhookAt ?? null,
    };
  }

  /**
   * Connects or updates the link (R1). When the repo or the token changes, GitHub is asked first (repo, label, releases): a refusal is a
   * 400 with the reason and nothing is saved. Another repo than before clears every issue's GitHub link (R10).
   */
  async connect(t: TenantStore, projectId: string, dto: GithubSettingsDto) {
    const orgId = t.orgId!;
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    const link = await this.prisma.withOrg(orgId, (tx) => tx.githubLink.findUnique({ where: { projectId } }));
    const wasLinked = !!(p.githubRepo && link);
    const repoChanged = !wasLinked || p.githubRepo!.toLowerCase() !== dto.repo.toLowerCase();
    const newToken = dto.token?.trim() || undefined;
    const token = newToken ?? (link ? decrypt(link.tokenEnc) : undefined);
    if (!token) throw new BadRequestException('A GitHub token is required to connect a repository');
    // The saved token was given for one repo: pointing it at another one it can reach needs the admin to enter it again.
    if (wasLinked && repoChanged && !newToken) throw new BadRequestException('Enter the token again to change the repository');

    let repo = { name: p.githubRepo!, id: p.githubRepoId, htmlUrl: p.githubHtmlUrl, private: link?.repoPrivate ?? true };
    let releases: ReturnType<typeof releaseAnnotation>[] = [];
    if (repoChanged || newToken) {
      const client = new GithubClient(token, dto.repo);
      try {
        const r = await client.getRepo();
        repo = { name: r.full_name, id: Number.isSafeInteger(r.id) ? BigInt(r.id) : null, htmlUrl: r.html_url, private: r.private };
        await client.ensureLabel(LABEL, '6f42c1', 'Error reported by SheepTrack');
      } catch (e) {
        if (!(e instanceof GithubError)) throw e;
        if (e.status === 0 || e.status >= 500) throw new BadGatewayException(`GitHub could not be reached: ${e.message}`);
        throw new BadRequestException(explain(e));
      }
      // Releases need Contents: read. Missing, the link still works (issues): the annotations are only a bonus.
      releases = await client.listReleases(RELEASES_FETCHED).then((rs) => rs.map(releaseAnnotation).filter(Boolean).slice(0, RELEASES_ON_CONNECT)).catch((e: Error) => {
        this.log.warn(`project ${projectId}: releases not imported (${e.message})`);
        return [];
      });
    }

    const now = new Date();
    const autoIssues = dto.autoIssues ?? p.githubAutoIssues;
    // Automatic issues only for errors seen from now on: turning it on (or pointing at a new repo) must not flood GitHub with the backlog (R3).
    const autoSince = repoChanged || (autoIssues && !p.githubAutoIssues) ? now : p.githubAutoSince;
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.project.update({
        where: { id: projectId },
        data: {
          githubRepo: repo.name, githubRepoId: repo.id, githubHtmlUrl: repo.htmlUrl, githubAutoIssues: autoIssues, githubAutoSince: autoSince,
          githubSourceRoot: dto.sourceRoot === undefined ? undefined : normalizeSourceRoot(dto.sourceRoot),
          githubTagPrefix: dto.tagPrefix?.trim(), githubAutoThreshold: dto.autoThreshold,
        },
      });
      const verified = repoChanged || newToken ? { repoPrivate: repo.private, lastError: null, pausedUntil: null } : {};
      const secret = newToken ? { tokenEnc: encrypt(newToken), tokenHint: newToken.slice(-4) } : {};
      if (link) await tx.githubLink.update({ where: { projectId }, data: { ...secret, ...verified } });
      else await tx.githubLink.create({ data: { projectId, organizationId: orgId, tokenEnc: encrypt(token), tokenHint: token.slice(-4), webhookSecretEnc: encrypt(randomToken(32)), repoPrivate: repo.private } });
      if (repoChanged) await this.clearIssueLinks(tx, projectId);
      const notes = releases.filter((r): r is NonNullable<typeof r> => !!r);
      if (notes.length) {
        await tx.annotation.createMany({ data: notes.map((r) => ({ projectId, organizationId: orgId, ts: r.ts, text: r.text, source: 'github', externalId: r.externalId })), skipDuplicates: true });
      }
      await this.audit.log(orgId, t.principal, repoChanged ? 'github.connect' : 'github.update', projectId, {
        repo: repo.name, tokenChanged: !!newToken, autoIssues, autoThreshold: dto.autoThreshold ?? p.githubAutoThreshold, releases: notes.length,
      }, tx);
    });
    return this.settings(t, projectId);
  }

  /** Unlinks the repo: secrets dropped, issue links cleared (they point into a repo the project no longer knows). Imported annotations stay. */
  async disconnect(t: TenantStore, projectId: string) {
    const orgId = t.orgId!;
    await this.prisma.withOrg(orgId, async (tx) => {
      const p = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { githubRepo: true } });
      await tx.project.update({ where: { id: projectId }, data: { githubRepo: null, githubRepoId: null, githubHtmlUrl: null, githubAutoIssues: false, githubAutoSince: null } });
      await tx.githubLink.deleteMany({ where: { projectId } });
      await this.clearIssueLinks(tx, projectId);
      await this.audit.log(orgId, t.principal, 'github.disconnect', projectId, { repo: p.githubRepo }, tx);
    });
  }

  /** What was learned from the old repo goes: the issue links, and the suspect-commit cache. */
  private async clearIssueLinks(tx: Tx, projectId: string) {
    await tx.githubBlameCache.deleteMany({ where: { projectId } });
    await tx.issue.updateMany({
      where: { projectId, OR: [{ githubState: { not: null } }, { githubIssueNumber: { not: null } }] },
      data: { githubIssueNumber: null, githubIssueUrl: null, githubState: null, githubClaimedAt: null },
    });
  }

  // ---------- issue creation ----------

  /** "Create a GitHub issue" button (R2): the existing one when already linked, 409 while another creation runs, 502 with the reason on a GitHub error. */
  async createForIssue(t: TenantStore, projectId: string, issueId: string) {
    const orgId = t.orgId!;
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: projectSelect });
    const link = p.githubRepo ? await this.prisma.withOrg(orgId, (tx) => tx.githubLink.findUnique({ where: { projectId } })) : null;
    if (!p.githubRepo || !link) throw new BadRequestException('No GitHub repository is linked to this project');
    if (!UUID_RE.test(issueId)) throw new NotFoundException('Issue not found');
    const client = new GithubClient(decrypt(link.tokenEnc), p.githubRepo);
    let r: Awaited<ReturnType<GithubService['createLinked']>>;
    try {
      r = await this.createLinked(client, p, issueId, true);
    } catch (e) {
      if (!(e instanceof GithubError)) throw e;
      await this.recordFailure(p, e);
      throw new BadGatewayException(e.status === 0 || e.status >= 500 ? `${explain(e)}: the issue may still appear, try again in a few minutes` : explain(e));
    }
    if (r === 'busy') throw new ConflictException('A GitHub issue is already being created for this error: try again in a few minutes');
    if (r === 'dropped') throw new ConflictException('The GitHub link of this project changed while the issue was being created: reload and try again');
    const row = await this.prisma.withOrg(orgId, (tx) => tx.issue.findFirstOrThrow({ where: { id: issueId, projectId } }));
    if (r === 'created') await this.audit.log(orgId, t.principal, 'issue.github.create', issueId, { number: row.githubIssueNumber });
    return row;
  }

  /**
   * Claims the issue row, then creates (or finds back) its GitHub issue and stores it. Never two GitHub issues for one SheepTrack issue:
   * the claim commits before any GitHub call, and a stale claim (crash after the create) first looks for the marker in recent issues (R12).
   * `allowGone`: the button may recreate an issue deleted on GitHub; the job never does (R9).
   */
  private async createLinked(client: GithubClient, p: LinkedProject, issueId: string, allowGone: boolean): Promise<'linked' | 'busy' | 'created' | 'dropped'> {
    const claim = await this.prisma.withOrg(p.organizationId, async (tx) => {
      const [row] = await tx.$queryRaw<{ state: string | null; stale: boolean }[]>`
        SELECT github_state AS state, coalesce(github_claimed_at < now() - ${STALE_CLAIM}::interval, true) AS stale
        FROM issues WHERE id = ${issueId}::uuid AND project_id = ${p.id}::uuid FOR UPDATE`;
      if (!row) throw new NotFoundException('Issue not found');
      // The run may have started before a disconnect or a repo change: never create with the old repo or token, nor store its number.
      const [cur, link] = await Promise.all([
        tx.project.findUnique({ where: { id: p.id }, select: { githubRepo: true } }), tx.githubLink.findUnique({ where: { projectId: p.id }, select: { projectId: true } }),
      ]);
      if (!link || cur?.githubRepo?.toLowerCase() !== client.repo.toLowerCase()) return 'dropped' as const;
      if (row.state === 'open' || row.state === 'closed') return 'linked' as const;
      if (row.state === 'pending' && !row.stale) return 'busy' as const;
      if (row.state === 'gone' && !allowGone) return 'linked' as const;
      await tx.issue.update({ where: { id: issueId }, data: { githubState: 'pending', githubClaimedAt: new Date() } });
      return { prev: row.state };
    });
    if (typeof claim === 'string') return claim;

    // Any failure keeps the claim: it goes stale and the next attempt looks for the marker first, so an issue GitHub did create
    // (no answer, 5xx, unreadable 2xx body) is found back instead of doubled. Only a 4xx refusal of the create itself releases it.
    let gi = claim.prev === 'pending' ? await this.findByMarker(client, issueId) : undefined;
    if (!gi) {
      const text = { ...(await this.issueText(p, issueId)), labels: [LABEL] };
      try {
        gi = await client.createIssue(text);
      } catch (e) {
        if (e instanceof GithubError && e.status >= 400 && e.status < 500) {
          await this.prisma.withOrg(p.organizationId, (tx) => tx.issue.updateMany({
            where: { id: issueId, githubState: 'pending' }, data: { githubState: claim.prev === 'gone' ? 'gone' : null, githubClaimedAt: null },
          }));
        }
        throw e;
      }
    }
    const stored = await this.prisma.withOrg(p.organizationId, async (tx) => {
      const [own] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM issues WHERE id = ${issueId}::uuid AND github_state = 'pending' FOR UPDATE`;
      if (!own) return false; // the claim was taken back meanwhile (repo changed, link removed): store nothing
      // GitHub just gave this number to our issue, so another error still holding it points at a GitHub issue that no longer
      // exists (repo deleted and recreated under the same name): that link is dead, and keeping it would break the unique index.
      await tx.issue.updateMany({
        where: { projectId: p.id, githubIssueNumber: gi.number, id: { not: issueId } },
        data: { githubIssueNumber: null, githubIssueUrl: null, githubState: 'gone', githubClaimedAt: null },
      });
      await tx.issue.updateMany({
        where: { id: issueId, githubState: 'pending' },
        data: { githubIssueNumber: gi.number, githubIssueUrl: gi.html_url, githubState: gi.state === 'closed' ? 'closed' : 'open', githubClaimedAt: null },
      });
      return true;
    });
    return stored ? 'created' : 'dropped';
  }

  private async findByMarker(client: GithubClient, issueId: string): Promise<GithubIssue | undefined> {
    const marker = issueMarker(issueId);
    return (await client.listLabelled(LABEL)).find((i) => i.body?.includes(marker));
  }

  /** Title and body from the issue and its latest occurrence (stack de-obfuscated when the release has source maps). */
  private async issueText(p: LinkedProject, issueId: string) {
    const issue = await this.prisma.withOrg(p.organizationId, (tx) => tx.issue.findFirstOrThrow({ where: { id: issueId, projectId: p.id } }));
    const [last] = await this.prisma.withOrg(p.organizationId, (tx) => tx.$queryRaw<{ props: Record<string, unknown> }[]>`
      SELECT props FROM events WHERE project_id = ${p.id}::uuid AND name = '$error' AND props->>'fingerprint' = ${issue.fingerprint}
        AND ts <= ${issue.lastSeen.toISOString()}::timestamptz + interval '1 minute'
      ORDER BY ts DESC LIMIT 1`);
    const props = last?.props ?? {};
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const stack = str(props.stack);
    const resolved = stack ? await this.maps.deobfuscate(p.organizationId, p.id, props.release ?? props.app_version, stack).catch(() => null) : null;
    return buildIssue({
      id: issue.id, orgId: p.organizationId, projectId: p.id, title: issue.title, count: issue.count, firstSeen: issue.firstSeen, lastSeen: issue.lastSeen,
      lastVersion: issue.lastVersion, message: str(props.message), stack: resolved ?? stack,
    }, config.publicUrl);
  }

  // ---------- suspect commit ----------

  /**
   * The commit that last changed the line of the top in-app frame of the issue's latest occurrence that has a release and a stack, read
   * at the release's ref through the linked repo. Answers 200 with a `reason` instead of failing when there is nothing to show: the
   * page is only richer with it. Cached (see BLAME_TTL_MS); a paused project (rate limit, refused token) is not asked at all.
   */
  async suspectCommit(t: TenantStore, projectId: string, issueId: string, now = new Date()): Promise<SuspectResult> {
    const orgId = t.orgId!;
    if (!UUID_RE.test(issueId)) throw new NotFoundException('Issue not found');
    const p = await this.prisma.project.findUniqueOrThrow({ where: { id: projectId }, select: { ...projectSelect, githubSourceRoot: true, githubTagPrefix: true, githubHtmlUrl: true } });
    const issue = await this.prisma.withOrg(orgId, (tx) => tx.issue.findFirst({ where: { id: issueId, projectId }, select: { fingerprint: true, lastSeen: true } }));
    if (!issue) throw new NotFoundException('Issue not found');
    const none = (reason: SuspectReason, frame: SuspectResult['frame'] = null, extra: Partial<SuspectResult> = {}): SuspectResult => ({ commit: null, reason, frame, ...extra });
    const link = p.githubRepo ? await this.prisma.withOrg(orgId, (tx) => tx.githubLink.findUnique({ where: { projectId } })) : null;
    if (!p.githubRepo || !link) return none('not_linked');

    const [last] = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<{ props: Record<string, unknown> }[]>`
      SELECT props FROM events WHERE project_id = ${projectId}::uuid AND name = '$error' AND props->>'fingerprint' = ${issue.fingerprint}
        AND ts <= ${issue.lastSeen.toISOString()}::timestamptz + interval '1 minute'
        AND jsonb_typeof(props->'stack') = 'string' AND jsonb_typeof(coalesce(props->'release', props->'app_version')) = 'string'
        AND coalesce(props->>'release', props->>'app_version') <> ''
      ORDER BY ts DESC LIMIT 1`);
    if (!last) return none('no_release');
    const release = (last.props.release ?? last.props.app_version) as string, raw = last.props.stack as string;
    const stack = (await this.maps.deobfuscate(orgId, projectId, release, raw).catch(() => null)) ?? raw;
    const target = suspectTarget(stack, release, { sourceRoot: p.githubSourceRoot, tagPrefix: p.githubTagPrefix });
    if (!target) return none('no_frame');
    const frame = { path: target.path, line: target.line, ref: target.ref };
    const repo = p.githubRepo;
    const key = { projectId, repo, ref: target.ref, path: target.path, line: target.line };
    // The whole lookup (cache, GitHub, cache write) is shared by readers of the same line: ten people opening one error make one call.
    const flight = `${projectId}\n${repo}\n${target.ref}\n${target.path}\n${target.line}`;
    let job = this.blames.get(flight);
    if (!job) {
      job = this.blameLookup(p, link, key, now).finally(() => this.blames.delete(flight));
      this.blames.set(flight, job);
    }
    const r = await job;
    return { ...r, frame };
  }

  private async blameLookup(p: LinkedProject, link: { tokenEnc: string; pausedUntil: Date | null }, key: { projectId: string; repo: string; ref: string; path: string; line: number }, now: Date): Promise<Omit<SuspectResult, 'frame'>> {
    const orgId = p.organizationId;
    const none = (reason: SuspectReason, extra: Partial<SuspectResult> = {}) => ({ commit: null, reason, ...extra });
    const cached = await this.prisma.withOrg(orgId, (tx) => tx.githubBlameCache.findUnique({ where: { projectId_repo_ref_path_line: key } }));
    if (cached && cached.expiresAt > now) {
      return cached.found && cached.sha && cached.url ? { commit: { sha: cached.sha, authorLogin: cached.authorLogin, message: cached.message ?? '', committedAt: cached.committedAt?.toISOString() ?? null, url: cached.url }, reason: null } : none('not_found');
    }
    if (link.pausedUntil && link.pausedUntil > now) return none('paused', { pausedUntil: link.pausedUntil });

    let found: GithubBlameCommit | null;
    try { found = await new GithubClient(decrypt(link.tokenEnc), key.repo).blameLine(key.ref, key.path, key.line); } catch (e) {
      if (!(e instanceof GithubError)) throw e;
      await this.recordFailure(p, e, now);
      const paused = e.rateLimited || [401, 403, 404].includes(e.status);
      return none(paused ? 'paused' : 'unavailable', paused ? { pausedUntil: e.rateLimited ? e.resetAt ?? null : new Date(now.getTime() + AUTH_PAUSE_MS) } : {});
    }
    const htmlUrl = (await this.prisma.project.findUnique({ where: { id: key.projectId }, select: { githubHtmlUrl: true } }))?.githubHtmlUrl ?? '';
    const url = found && (/^https?:\/\//i.test(found.url) ? found.url : `${htmlUrl.replace(/\/+$/, '')}/commit/${found.sha}`);
    const when = found && !Number.isNaN(new Date(found.committedAt).getTime()) ? new Date(found.committedAt) : null;
    await this.prisma.withOrg(orgId, async (tx) => {
      const data = { organizationId: orgId, found: !!found, sha: found?.sha ?? null, authorLogin: found?.authorLogin ?? null, message: found?.message ?? null, committedAt: when, url: url || null, expiresAt: new Date(now.getTime() + (found ? BLAME_TTL_MS : BLAME_MISS_TTL_MS)) };
      await tx.githubBlameCache.upsert({ where: { projectId_repo_ref_path_line: key }, create: { ...key, ...data }, update: data });
      await tx.githubBlameCache.deleteMany({ where: { projectId: key.projectId, expiresAt: { lt: now } } }); // expired rows never pile up
    });
    return found && url ? { commit: { sha: found.sha, authorLogin: found.authorLogin, message: found.message, committedAt: when?.toISOString() ?? null, url }, reason: null } : none('not_found');
  }

  // ---------- failures ----------

  /** Rate limit: pause until the reset. Bad token, missing permission, repo gone: `lastError` for the settings page and a 10-minute pause (R8). */
  private async recordFailure(p: Pick<LinkedProject, 'id' | 'organizationId'>, e: GithubError, now = new Date()) {
    let data: { lastError?: string; pausedUntil: Date } | undefined;
    if (e.rateLimited) data = { pausedUntil: e.resetAt ?? new Date(now.getTime() + 60_000) };
    else if ([401, 403, 404].includes(e.status)) data = { lastError: explain(e), pausedUntil: new Date(now.getTime() + AUTH_PAUSE_MS) };
    if (data) await this.prisma.withOrg(p.organizationId, (tx) => tx.githubLink.updateMany({ where: { projectId: p.id }, data }));
    else this.log.warn(`project ${p.id}: ${explain(e)} (retried next run)`);
  }

  // ---------- webhook ----------

  /**
   * One signed delivery for a project. Returns false (the caller answers 401 with no detail) for an unknown project, no link or a bad signature.
   * Status changes run in withOrg(organization of the project): a public route has no request tenant.
   */
  async webhook(projectId: string, raw: Buffer, h: { event?: string; signature?: string; contentType?: string }): Promise<boolean> {
    if (!UUID_RE.test(projectId)) return false;
    const found = await this.prisma.project.findUnique({ where: { id: projectId }, select: projectSelect });
    if (!found?.githubRepo) return false;
    let p = { ...found, githubRepo: found.githubRepo };
    const link = await this.prisma.withOrg(p.organizationId, (tx) => tx.githubLink.findUnique({ where: { projectId } }));
    if (!link || !verifyGithubSignature(raw, h.signature, decrypt(link.webhookSecretEnc))) return false;

    await this.prisma.withOrg(p.organizationId, (tx) => tx.githubLink.update({ where: { projectId }, data: { lastWebhookAt: new Date() } }));
    let body: Record<string, any>;
    try { body = parseWebhookBody(raw, h.contentType) as Record<string, any>; } catch { return true; } // signed but unreadable: nothing to do
    if (h.event === 'ping' || !body || typeof body !== 'object') return true;
    // A hook set up on another repo with the same secret changes nothing here. Matched on GitHub's repo id when known, so a renamed
    // or transferred repo keeps working (and its new name is taken); on the name otherwise (links made before the id was stored).
    const repo = body.repository ?? {};
    const name = String(repo.full_name ?? '');
    if (p.githubRepoId !== null) {
      if (!Number.isSafeInteger(repo.id) || BigInt(repo.id) !== p.githubRepoId) return true;
      if (name.toLowerCase() !== p.githubRepo.toLowerCase() && REPO_RE.test(name) && /^https?:\/\//i.test(String(repo.html_url ?? ''))) {
        await this.prisma.withOrg(p.organizationId, (tx) => tx.project.update({ where: { id: p.id }, data: { githubRepo: name, githubHtmlUrl: String(repo.html_url) } }));
        p = { ...p, githubRepo: name };
      }
    } else if (name.toLowerCase() !== p.githubRepo.toLowerCase()) return true;
    if (h.event === 'issues' && Number.isInteger(body.issue?.number)) await this.onIssueEvent(p, String(body.action), body.issue.number);
    else if (h.event === 'release' && body.action === 'published' && body.release) await this.onRelease(p, body.release);
    return true;
  }

  /**
   * closed → resolved (resolvedVersion = lastVersion), reopened → open, deleted → gone (R6). The GitHub state is always recorded; the
   * status only changes when it differs, so the echo of our own close/reopen is a no-op and never turns "ignored" into "resolved".
   */
  private async onIssueEvent(p: LinkedProject, action: string, number: number) {
    await this.prisma.withOrg(p.organizationId, async (tx) => {
      const cur = await tx.issue.findFirst({ where: { projectId: p.id, githubIssueNumber: number } });
      if (!cur) return;
      if (action === 'deleted') { await tx.issue.update({ where: { id: cur.id }, data: { githubState: 'gone' } }); return; }
      if (action !== 'closed' && action !== 'reopened') return;
      const state = action === 'closed' ? 'closed' : 'open';
      if (cur.githubState === state) return; // our own change coming back
      const status = action === 'closed'
        ? (cur.status === 'open' || cur.status === 'regressed' ? 'resolved' : null)
        : (cur.status === 'resolved' || cur.status === 'ignored' ? 'open' : null);
      const resolvedVersion = status ? resolvedVersionFor(status, cur.lastVersion) : undefined;
      await tx.issue.update({ where: { id: cur.id }, data: { githubState: state, ...(status ? { status, resolvedVersion } : {}) } });
      if (status) await this.audit.log(p.organizationId, WEBHOOK_ACTOR, 'issue.status', cur.id, { status, resolvedVersion: resolvedVersion ?? null, via: 'github', githubIssue: number }, tx);
    });
  }

  /** Published release → annotation "Release <tag>", once (R7). */
  private async onRelease(p: LinkedProject, release: Record<string, any>) {
    const a = releaseAnnotation({ id: Number(release.id), tag_name: String(release.tag_name ?? ''), draft: release.draft === true, published_at: release.published_at ?? null });
    if (!a || !Number.isFinite(Number(release.id))) return;
    await this.prisma.withOrg(p.organizationId, (tx) => tx.annotation.createMany({
      data: [{ projectId: p.id, organizationId: p.organizationId, ts: a.ts, text: a.text, source: 'github', externalId: a.externalId }], skipDuplicates: true,
    }));
  }

  // ---------- sync job ----------

  @Interval('github-sync', 30_000)
  async tick() {
    if (this.running) return; // a slow run (many projects, GitHub timeouts) is not stacked by the next tick
    this.running = true;
    try {
      // No linked project (most instances): no lock connection every 30 s.
      if (!(await this.prisma.project.count({ where: { githubRepo: { not: null } } }))) return;
      await runLocked(this.log, 'github-sync', () => this.reconcile());
    } catch (err) {
      this.log.error(`github-sync failed: ${(err as Error).message}`);
    } finally { this.running = false; }
  }

  /** One pass over every linked project: outgoing states first (R4, R5), then automatic issues (R3). One project failing never stops the others. */
  async reconcile(now = new Date()) {
    for (const p of await this.prisma.project.findMany({ where: { githubRepo: { not: null } }, select: projectSelect, orderBy: { createdAt: 'asc' } })) {
      try { await this.syncProject(p, now); } catch (err) { this.log.error(`project ${p.id}: ${(err as Error).message}`); }
    }
  }

  private async syncProject(p: LinkedProject, now: Date) {
    const link = await this.prisma.withOrg(p.organizationId, (tx) => tx.githubLink.findUnique({ where: { projectId: p.id } }));
    if (!link || (link.pausedUntil && link.pausedUntil > now)) return;
    const client = new GithubClient(decrypt(link.tokenEnc), p.githubRepo!);
    let worked = false;
    try {
      // What GitHub shows differs from what SheepTrack says: wanted = open while open/regressed, closed otherwise.
      const drift = await this.prisma.withOrg(p.organizationId, (tx) => tx.$queryRaw<{ id: string; status: string; number: number; state: string; last_version: string | null; resolved_version: string | null }[]>`
        SELECT id, status, github_issue_number AS number, github_state AS state, last_version, resolved_version FROM issues
        WHERE project_id = ${p.id}::uuid AND github_state IN ('open', 'closed') AND github_issue_number IS NOT NULL
          AND (status IN ('open', 'regressed')) <> (github_state = 'open')
        ORDER BY last_seen DESC LIMIT ${SYNC_PER_RUN}::int`);
      for (const i of drift) { if (await this.perIssue(p, i.id, () => this.pushState(client, p, i))) worked = true; }

      if (p.githubAutoIssues && p.githubAutoSince) {
        const due = await this.prisma.withOrg(p.organizationId, (tx) => tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM issues
          WHERE project_id = ${p.id}::uuid AND status IN ('open', 'regressed') AND count >= ${p.githubAutoThreshold}::bigint
            AND last_seen >= ${p.githubAutoSince!.toISOString()}::timestamptz
            AND (github_state IS NULL OR (github_state = 'pending' AND github_claimed_at < now() - ${STALE_CLAIM}::interval))
          ORDER BY count DESC, id LIMIT ${AUTO_PER_RUN}::int`);
        for (const i of due) { if (await this.perIssue(p, i.id, () => this.createLinked(client, p, i.id, false))) worked = true; }
      }
      if (link.lastError && worked) {
        await this.prisma.withOrg(p.organizationId, (tx) => tx.githubLink.updateMany({ where: { projectId: p.id }, data: { lastError: null } }));
      }
    } catch (e) {
      if (!(e instanceof GithubError)) throw e;
      await this.recordFailure(p, e, now);
    }
  }

  /**
   * One issue of a sync run. Project-wide failures (rate limit, token or repo refused, GitHub unreachable) are rethrown so the run stops
   * and recordFailure pauses the project; anything else (GitHub refusing this one issue, an odd answer) is logged and the run goes on,
   * so one issue GitHub always refuses cannot block the others. Returns whether it went through.
   */
  private async perIssue(p: LinkedProject, issueId: string, work: () => Promise<unknown>): Promise<boolean> {
    try { await work(); return true; } catch (e) {
      if (e instanceof GithubError && (e.rateLimited || e.status === 0 || [401, 403, 404].includes(e.status))) throw e;
      this.log.warn(`project ${p.id}, issue ${issueId}: ${e instanceof GithubError ? explain(e) : (e as Error).message} (retried next run)`);
      return false;
    }
  }

  /** Close or reopen on GitHub, then record it and comment. A 404/410 while the repo still answers means the issue was deleted (R9). */
  private async pushState(client: GithubClient, p: LinkedProject, i: { id: string; status: string; number: number; state: string; last_version: string | null; resolved_version: string | null }) {
    const want = wantedState(i.status);
    try {
      await client.updateIssue(i.number, want === 'closed' ? { state: 'closed', state_reason: i.status === 'ignored' ? 'not_planned' : 'completed' } : { state: 'open' });
    } catch (e) {
      if (!(e instanceof GithubError) || (e.status !== 404 && e.status !== 410)) throw e;
      if (e.status === 404) await client.getRepo(); // the repo itself gone or hidden: that 404 is a project failure (R8), thrown from here
      await this.prisma.withOrg(p.organizationId, (tx) => tx.issue.updateMany({ where: { id: i.id, githubState: i.state }, data: { githubState: 'gone' } }));
      return;
    }
    await this.prisma.withOrg(p.organizationId, (tx) => tx.issue.updateMany({ where: { id: i.id, githubState: i.state }, data: { githubState: want } }));
    // Comment after the state change: a failed comment is not retried, a retried close would post it twice.
    await client.comment(i.number, stateComment(i.status, i.last_version, i.resolved_version)).catch((e: Error) => this.log.warn(`project ${p.id}: comment on #${i.number} failed (${e.message})`));
  }
}
