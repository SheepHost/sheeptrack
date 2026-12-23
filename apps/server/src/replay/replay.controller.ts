import { BadRequestException, Controller, Delete, Get, HttpCode, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { MinRole, Resource, Tenant, Capability } from '../auth/decorators.js';
import { AuditService } from '../core/audit.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { PERSONAL_DATA_DETAIL, pathOnly, personalDataHidden, refusePersonalData } from '../auth/personal-data.js';
import { SessionsQuery } from './dto.js';
import { chunkForClient, ReplayService } from './replay.service.js';

/** Relays one stored chunk, gzip as stored when the client accepts it (shared with the public share-link routes, which pass their own `no-store`: a revoked link must stop working at once). */
export async function sendChunk(replay: ReplayService, res: Response, orgId: string, projectId: string, sessionId: string, seqRaw: string, cacheControl = 'private, max-age=300') {
  if (!/^\d{1,7}$/.test(seqRaw)) throw new BadRequestException('seq must be a non-negative integer');
  const stored = await replay.chunkBlob(orgId, projectId, sessionId, Number(seqRaw));
  // The stored gzip bytes go out as they are; they are only converted for a client that refuses gzip (or when the store inflated them).
  const { data, gzipped } = await chunkForClient(stored, Boolean(res.req.acceptsEncodings('gzip')));
  res.setHeader('Content-Type', 'application/json');
  if (gzipped) res.setHeader('Content-Encoding', 'gzip');
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('Content-Length', String(data.length));
  res.setHeader('Cache-Control', cacheControl);
  res.end(data);
}

/** Event properties a member without view_personal_data still gets with a session: what the player and the timeline need to draw it. */
const TECHNICAL_PROPS = ['screen', 'selector', 'type', 'method', 'status', 'duration_ms', 'size', 'level', 'fingerprint', 'tag', 'max_pct'] as const;

/** A session row for a custom role without view_personal_data: no user identifier, entry address without query string. */
export const sessionWithoutPersons = <T extends { distinctId: unknown; entryUrl: unknown }>(s: T): T => ({ ...s, distinctId: null, entryUrl: pathOnly(s.entryUrl) });

/**
 * A timeline event for a custom role without view_personal_data: no user identifier, and of its properties only the technical
 * ones; addresses lose their query string, an error keeps its message (as in the issue detail), console output goes.
 */
export const eventWithoutPersons = <T extends { name: string; distinctId: unknown; props: unknown }>(e: T): T => {
  const p = e.props && typeof e.props === 'object' && !Array.isArray(e.props) ? (e.props as Record<string, unknown>) : null;
  if (!p) return { ...e, distinctId: null, props: null };
  const kept: Record<string, unknown> = {};
  for (const k of TECHNICAL_PROPS) if (k in p) kept[k] = p[k];
  if (typeof p['url'] === 'string') kept['url'] = pathOnly(p['url']);
  if (e.name === '$error' && 'message' in p) kept['message'] = p['message'];
  return { ...e, distinctId: null, props: kept };
};

/** Session list, detail and replay chunks (FR-RPW-07/08/16). */
@ApiTags('replay')
@Capability('view_replays')
@Resource('sessions')
@Controller('api/v1/projects/:projectId/sessions')
export class ReplayController {
  constructor(private readonly replay: ReplayService, private readonly audit: AuditService) {}

  @ApiOperation({ summary: 'Filterable, sortable session list with cursor pagination: { items, nextCursor }' })
  @Get()
  async list(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Query() q: SessionsQuery) {
    const hidden = personalDataHidden(t);
    if (q.distinctId) refusePersonalData(PERSONAL_DATA_DETAIL.distinct_id, t);
    if (hidden) await this.replay.refuseNamingCohorts(t, projectId, q);
    const page = await this.replay.list(t.orgId!, projectId, q, t.principal?.kind === 'user' ? t.principal.id : undefined, { pathOnlyUrls: hidden, live: true });
    return hidden ? { ...page, items: page.items.map(sessionWithoutPersons) } : page;
  }

  @ApiOperation({ summary: '{ session, events, truncated, totalEvents, omitted }: metadata and the events of the session (timeline: clicks, errors, network, console, custom). Past 5000 events the first and last 2500 are returned: truncated is true and omitted = { count, afterIndex, from, to } locates the gap' })
  @Get(':sessionId')
  async detail(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    const d = await this.replay.detail(t.orgId!, projectId, sessionId);
    // A custom role without personal data still watches the replay (view_replays): who the user is and the raw properties go.
    return personalDataHidden(t) ? { ...d, session: sessionWithoutPersons(d.session), events: d.events.map(eventWithoutPersons) } : d;
  }

  @ApiOperation({ summary: 'Chunk index in playback order: [{ seq, kind, bytes, firstTs, lastTs, hasFullSnapshot }] (hasFullSnapshot: playback can start from that chunk)' })
  @Get(':sessionId/replay')
  chunks(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    return this.replay.chunks(t.orgId!, projectId, sessionId);
  }

  @ApiOperation({ summary: 'One chunk, relayed from S3 as gzip (Content-Encoding: gzip, JSON once inflated)' })
  @Get(':sessionId/replay/:seq')
  async chunk(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string, @Param('seq') seq: string, @Res() res: Response) {
    await sendChunk(this.replay, res, t.orgId!, projectId, sessionId, seq);
  }

  @ApiOperation({ summary: 'Deletes the session: chunks (S3 + rows), events and the session row' })
  @MinRole('admin')
  @Delete(':sessionId')
  @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    const r = await this.replay.remove(t.orgId!, projectId, sessionId);
    await this.audit.log(t.orgId!, t.principal, 'session.delete', sessionId, { projectId, ...r });
  }
}
