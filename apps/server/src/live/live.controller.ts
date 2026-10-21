import { Controller, Param, Query, Sse, type MessageEvent } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { LiveQueryDto } from '../analytics/dto.js';
import type { LiveCursor } from '../analytics/sql/events.js';
import { Tenant } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';

const POLL_MS = 2000;

/** Live feed (FR-ANA-02): Server-Sent Events, one "event" message per new event, in arrival order. */
@ApiTags('live')
@Controller('api/v1/projects/:projectId/live')
export class LiveController {
  constructor(private readonly analytics: AnalyticsService) {}

  /** Starts with the 30 latest events, then pushes new ones within ~2 s (NFR-04). */
  @Sse()
  @ApiProduces('text/event-stream')
  stream(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: LiveQueryDto): Observable<MessageEvent> {
    const orgId = t.orgId!; // captured now: the request context does not follow the timers
    return new Observable<MessageEvent>((sub) => {
      let cursor: LiveCursor | null = null;
      let first = true, busy = false, stopped = false;
      const tick = async () => {
        if (busy || stopped) return;
        busy = true;
        try {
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
}
