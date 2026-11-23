import { Controller, Param, Query, Req, Sse, type MessageEvent } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { LiveQueryDto } from '../analytics/dto.js';
import type { LiveCursor } from '../analytics/sql/events.js';
import { AuthService } from '../auth/auth.service.js';
import { Resource, Tenant } from '../auth/decorators.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { credentialsExpiry } from './live.lib.js';

const POLL_MS = 2000;
const RECHECK_MS = 60_000;

/** Live feed (FR-ANA-02): Server-Sent Events, one "event" message per new event, in arrival order. */
@ApiTags('live')
@Resource('analytics')
@Controller('api/v1/projects/:projectId/live')
export class LiveController {
  constructor(private readonly analytics: AnalyticsService, private readonly auth: AuthService, private readonly prisma: PrismaService) {}

  /**
   * Starts with the 30 latest events, then pushes new ones within ~2 s (NFR-04). The guard only ran at open: access is
   * re-checked every minute and the stream ends when the session expires or the access is revoked.
   */
  @Sse()
  @ApiProduces('text/event-stream')
  stream(@Req() req: Request, @Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: LiveQueryDto): Observable<MessageEvent> {
    const orgId = t.orgId!; // captured now: the request context does not follow the timers
    return new Observable<MessageEvent>((sub) => {
      let cursor: LiveCursor | null = null;
      let first = true, busy = false, stopped = false;
      let deadline = credentialsExpiry(req, t.principal!), checkedAt = Date.now();
      const close = () => {
        sub.next({ type: 'error', data: { message: 'Session expired or access revoked' } });
        sub.complete();
      };
      const tick = async () => {
        if (busy || stopped) return;
        busy = true;
        try {
          if (Date.now() - checkedAt >= RECHECK_MS) {
            checkedAt = Date.now();
            deadline = (await this.access(req, pid, orgId)) ?? 0;
          }
          if (Date.now() >= deadline) return close();
          const s = await this.analytics.scope(pid, orgId);
          const r = await this.analytics.store.live(s, cursor, first ? 30 : 200, q.environment);
          cursor = r.cursor;
          first = false;
          for (const e of r.events) sub.next({ type: 'event', id: e.id, data: e });
        } catch (err) {
          sub.next({ type: 'error', data: { message: (err as Error).message } });
        } finally {
          busy = false;
        }
      };
      void tick();
      const timer = setInterval(tick, POLL_MS);
      return () => { stopped = true; clearInterval(timer); };
    });
  }

  /** Same principal checks as AuthGuard for this project: returns the credentials' expiry, or null once revoked. */
  private async access(req: Request, pid: string, orgId: string): Promise<number | null> {
    const p = await this.auth.authenticate(req);
    if (!p) return null;
    if (p.kind === 'api_key') return p.projectId === pid ? Infinity : null;
    if (p.support && p.orgId !== orgId) return null;
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: orgId } }, select: { role: true } });
    return m ? credentialsExpiry(req, p) : null;
  }
}
