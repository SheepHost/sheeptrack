import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { sha256 } from '@sheeptrack/server/core/crypto.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import { RateLimiter } from '@sheeptrack/server/core/rate-limiter.js';
import { TenantContext } from '@sheeptrack/server/core/tenant-context.js';
import { ipBucket } from '@sheeptrack/server/ingest/guard.lib.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { ScimError, type HttpRequest } from './scim-protocol.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** `stscim_` + 43 base64url characters (32 random bytes). */
export const TOKEN_PREFIX = 'stscim_';
const TOKEN = /^Bearer\s+(stscim_[A-Za-z0-9_-]{20,100})\s*$/i;

/** Per organization: Entra and Okta pace themselves on 429 + Retry-After. Large first syncs run at a few requests per second. */
const ORG_RATE = { perSecond: 20, burst: 200 };
/** Per client IP, failed authentications only: a wrong token is refused with 401, then 429 once the bucket is empty. */
const FAIL_RATE = { perSecond: 1 / 6, burst: 20 };

export interface ScimRequest extends HttpRequest { scimToken?: { id: string; orgId: string } }

/**
 * Authentication of /scim/v2/:orgId. The routes are @Public() for the global guard (no session cookie, no CSRF, no API key: a session or an
 * `sk_` key sent here is ignored and the request refused), and this guard is the only way in: a bearer token of the scim_tokens table,
 * looked up with RLS set to the organization of the URL, so a token of another organization is never found. Then the module: without it,
 * a 402 in the SCIM format; the members already provisioned stay.
 */
@Injectable()
export class ScimGuard implements CanActivate {
  private readonly perOrg = new RateLimiter();
  private readonly failures = new RateLimiter();
  /** last_used_at is written at most once a minute per token. */
  private readonly touched = new Map<string, number>();

  constructor(private readonly prisma: PrismaService, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<ScimRequest>();
    const orgId = String(req.params?.orgId ?? '');
    const auth = req.headers.authorization;
    const m = TOKEN.exec(typeof auth === 'string' ? auth : '');
    // The failure limit is applied after the (indexed) lookup on purpose: identity providers send from shared egress addresses, and a
    // limit checked first would let anyone sending bad tokens from the same provider block every organization's valid token.
    const row = m && UUID.test(orgId)
      ? await this.prisma.withOrg(orgId, (tx) => tx.scimToken.findUnique({ where: { tokenHash: sha256(m[1]) }, select: { id: true, organizationId: true, revokedAt: true } }))
      : null;
    if (!row || row.revokedAt || row.organizationId !== orgId) {
      const wait = this.failures.take(`ip:${ipBucket(req.ip)}`, FAIL_RATE.perSecond, FAIL_RATE.burst);
      if (wait) throw new ScimError(429, 'Too many failed authentications: retry later', undefined, wait);
      throw new ScimError(401, 'Missing, wrong or revoked bearer token. Create a token in SheepTrack (Organization > SSO / Provisioning) and use the base URL shown there.');
    }
    const r = this.perOrg.check(`org:${orgId}`, ORG_RATE.perSecond, ORG_RATE.burst);
    if (r.wait) throw new ScimError(429, `Rate limit of ${ORG_RATE.perSecond} requests per second exceeded: retry after ${r.wait} s`, undefined, r.wait);
    if (!(await this.gate.has(orgId, 'scim'))) {
      throw new ScimError(402, 'SCIM provisioning is not part of the plan or licence of this SheepTrack organization (Enterprise module "scim"). Members already provisioned keep their access.');
    }
    req.scimToken = { id: row.id, orgId };
    TenantContext.set({ orgId });
    this.touch(orgId, row.id);
    return true;
  }

  private touch(orgId: string, id: string) {
    const now = Date.now();
    if (now - (this.touched.get(id) ?? 0) < 60_000) return;
    this.touched.set(id, now);
    if (this.touched.size > 10_000) for (const [k, t] of this.touched) if (now - t > 60_000) this.touched.delete(k);
    this.prisma.withOrg(orgId, (tx) => tx.scimToken.update({ where: { id }, data: { lastUsedAt: new Date() } })).catch(() => undefined);
  }
}
