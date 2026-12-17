import { BadRequestException, Controller, Delete, Get, HttpCode, Param, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { MinRole, Resource, Tenant, Capability } from '../auth/decorators.js';
import { AuditService } from '../core/audit.service.js';
import type { TenantStore } from '../core/tenant-context.js';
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

/** Session list, detail and replay chunks (FR-RPW-07/08/16). */
@ApiTags('replay')
@Capability('view_replays')
@Resource('sessions')
@Controller('api/v1/projects/:projectId/sessions')
export class ReplayController {
  constructor(private readonly replay: ReplayService, private readonly audit: AuditService) {}

  @ApiOperation({ summary: 'Filterable, sortable session list with cursor pagination: { items, nextCursor }' })
  @Get()
  list(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Query() q: SessionsQuery) {
    return this.replay.list(t.orgId!, projectId, q, t.principal?.kind === 'user' ? t.principal.id : undefined);
  }

  @ApiOperation({ summary: '{ session, events, truncated, totalEvents, omitted }: metadata and the events of the session (timeline: clicks, errors, network, console, custom). Past 5000 events the first and last 2500 are returned: truncated is true and omitted = { count, afterIndex, from, to } locates the gap' })
  @Get(':sessionId')
  detail(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    return this.replay.detail(t.orgId!, projectId, sessionId);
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
