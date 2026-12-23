import { Controller, Get, Header, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsISO8601, IsOptional } from 'class-validator';
import { Capability, Resource, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { personalDataHidden } from '@sheeptrack/server/auth/personal-data.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { eventWithoutPersons, sessionWithoutPersons } from '@sheeptrack/server/replay/replay.controller.js';
import { LiveReplayService } from './live-replay.service.js';

export class LiveQuery {
  @ApiPropertyOptional({ description: '`asOf` of the previous answer (ISO 8601). Without it: the last two minutes' })
  @IsOptional() @IsISO8601({ strict: true }) since?: string;
}

const date = { type: 'string', format: 'date-time' };
const UPDATES = {
  type: 'object',
  required: ['enabled', 'live', 'asOf', 'silentMs', 'session', 'chunks', 'events', 'overflow'],
  properties: {
    enabled: { type: 'boolean', description: 'false: the live view is switched off for the project' },
    live: { type: 'boolean', description: 'The recording was still arriving in the last two minutes' },
    asOf: { ...date, description: 'Pass it as `since` in the next call' },
    silentMs: { type: 'integer', nullable: true, description: 'Time since the last chunk arrived' },
    session: { type: 'object', additionalProperties: true, description: 'The session, as in GET /sessions/{sessionId}' },
    chunks: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Chunk index entries, as in GET /sessions/{sessionId}/replay' },
    events: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Events, as in GET /sessions/{sessionId}' },
    overflow: { type: 'boolean', description: 'Too many events since the last call: load the session again' },
  },
};

/** Follows a visit while it happens (paid module `live_replay`). Polled: each call goes through the same access checks as the replay itself. */
@ApiTags('replay')
@Resource('sessions')
@Capability('view_replays')
@RequireModule('live_replay')
@Controller('api/v1/projects/:projectId/sessions/:sessionId/live')
export class LiveReplayController {
  constructor(private readonly live: LiveReplayService) {}

  @ApiOperation({ summary: 'What a visit received since the last call: new chunks and events, and whether it is still live. Entries can come back in two answers: drop the ones already known (events by id, chunks by seq)' })
  @ApiResponse({ status: 200, schema: UPDATES })
  @Header('Cache-Control', 'no-store')
  @Get()
  async updates(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string, @Query() q: LiveQuery) {
    const u = await this.live.updates(t.orgId!, projectId, sessionId, q.since);
    return personalDataHidden(t) ? { ...u, session: sessionWithoutPersons(u.session), events: u.events.map(eventWithoutPersons) } : u;
  }
}
