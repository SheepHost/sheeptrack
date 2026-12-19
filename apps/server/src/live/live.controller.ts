import { Controller, ForbiddenException, Logger, NotFoundException, Param, Query, Req, Sse, UnauthorizedException, type ExecutionContext, type MessageEvent } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { LiveQueryDto } from '../analytics/dto.js';
import type { LiveCursor } from '../analytics/sql/events.js';
import { AuthService } from '../auth/auth.service.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { Restrictions } from '../auth/restrictions.service.js';
import { Resource, Tenant, Capability } from '../auth/decorators.js';
import { PrismaService } from '../core/prisma.service.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { TenantContext, type Principal, type TenantStore } from '../core/tenant-context.js';
import { credentialsExpiry } from './live.lib.js';

const POLL_MS = 2000;
const RECHECK_MS = 60_000;
/** Streams open at once: each polls the database every 2 s for as long as its tab stays open, so they cost like a request every 2 s. */
export const MAX_STREAMS_PER_PRINCIPAL = 5;
export const MAX_STREAMS_PER_ORG = 100;

/** Live feed (FR-ANA-02): Server-Sent Events, one "event" message per new event, in arrival order. */
@ApiTags('live')
@Capability('view_personal_data') // the live feed shows raw events as they arrive
@Resource('analytics')
@Controller('api/v1/projects/:projectId/live')
export class LiveController {
  private readonly log = new Logger('Live');
  /** Open streams per principal (`user:id` / `api_key:id`) and per organization, in this process. */
  private readonly open = new Map<string, number>();

  constructor(
    private readonly analytics: AnalyticsService,
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly reflector: Reflector,
    private readonly restrictions: Restrictions,
  ) {}

  /**
   * Starts with the 30 latest events, then pushes new ones within ~2 s (NFR-04). The guard only ran at open: access is
   * re-checked every minute and the stream ends when the session expires or the access is revoked.
   */
  @Sse()
  @ApiProduces('text/event-stream')
  stream(@Req() req: Request, @Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: LiveQueryDto): Observable<MessageEvent> {
    const orgId = t.orgId!; // captured now: the request context does not follow the timers
    const release = this.reserve(req, t);
    return new Observable<MessageEvent>((sub) => {
      let cursor: LiveCursor | null = null;
      let first = true, busy = false, stopped = false;
      let deadline = credentialsExpiry(req, t.principal!), checkedAt = Date.now();
      const close = (message = 'Session expired or access revoked') => {
        sub.next({ type: 'error', data: { message } });
        sub.complete();
      };
      const tick = async () => {
        if (busy || stopped) return;
        busy = true;
        try {
          if (Date.now() - checkedAt >= RECHECK_MS) {
            checkedAt = Date.now();
            deadline = (await this.access(req, orgId)) ?? 0;
          }
          if (Date.now() >= deadline) return close();
          const s = await this.analytics.scope(pid, orgId);
          const r = await this.analytics.store.live(s, cursor, first ? 30 : 200, q.environment);
          cursor = r.cursor;
          // Nothing yet: pin the cursor to now, or the next poll would again read "the latest 200" and drop older rows of a burst.
          if (first && !cursor) cursor = { at: new Date().toISOString(), id: '00000000-0000-0000-0000-000000000000' };
          first = false;
          for (const e of r.events) sub.next({ type: 'event', id: e.id, data: e });
        } catch (err) {
          // A deleted project would fail the same way every 2 s for as long as the tab stays open: end the stream.
          if (err instanceof NotFoundException) return close('Project not found');
          // Raw messages (database errors, SQL fragments) stay in the server log: the client only learns that the poll failed.
          this.log.warn(`live poll failed for project ${pid}: ${(err as Error).message}`);
          sub.next({ type: 'error', data: { message: 'Live feed temporarily unavailable' } });
        } finally {
          busy = false;
        }
      };
      void tick();
      const timer = setInterval(tick, POLL_MS);
      return () => { stopped = true; clearInterval(timer); release(); };
    });
  }

  /**
   * Counts the stream against its principal and its organization, or answers 429. The slot is given back when the stream is torn down
   * and also when the response closes, so that a stream Nest never subscribed to (the client left first) does not hold one.
   */
  private reserve(req: Request, t: TenantStore): () => void {
    const keys = [`org:${t.orgId}`, `${t.principal!.kind}:${t.principal!.id}`];
    const limits = [MAX_STREAMS_PER_ORG, MAX_STREAMS_PER_PRINCIPAL];
    keys.forEach((k, i) => {
      if ((this.open.get(k) ?? 0) >= limits[i]) throw new TooManyRequestsException(30, 'Too many live streams open: close another tab first');
    });
    for (const k of keys) this.open.set(k, (this.open.get(k) ?? 0) + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      for (const k of keys) {
        const n = (this.open.get(k) ?? 1) - 1;
        if (n > 0) this.open.set(k, n); else this.open.delete(k);
      }
    };
    req.res?.once('close', release);
    return release;
  }

  /**
   * Runs the real AuthGuard again for this stream (session or key still valid, membership, per-project role override,
   * API key scope on `analytics`), so the rules cannot drift from the ones applied when the stream was opened.
   * Returns the credentials' expiry, or null once access is lost; transient failures (database, rate limit) propagate.
   */
  private async access(req: Request, orgId: string): Promise<number | null> {
    let principal: Principal | null = null;
    // The guard authenticates through this wrapper, which keeps the principal for credentialsExpiry; CSRF only concerns non-GET calls.
    const auth = { authenticate: async (r: Request) => (principal = await this.auth.authenticate(r)), csrfOk: () => true } as unknown as AuthService;
    const guard = new AuthGuard(this.reflector, auth, this.prisma, this.restrictions); // a custom role assigned meanwhile ends the stream too
    const ctx = {
      getType: () => 'http', getHandler: () => LiveController.prototype.stream, getClass: () => LiveController,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader() {} }) }),
    } as unknown as ExecutionContext;
    try {
      // Own tenant store: the guard fills it, and the request's store (shared with the timers) stays untouched.
      const tenant = await TenantContext.run(async () => { await guard.canActivate(ctx); return TenantContext.get(); });
      if (tenant.orgId !== orgId || !principal) return null;
      return credentialsExpiry(req, principal);
    } catch (err) {
      if (err instanceof UnauthorizedException || err instanceof NotFoundException || err instanceof ForbiddenException) return null;
      throw err;
    }
  }
}
