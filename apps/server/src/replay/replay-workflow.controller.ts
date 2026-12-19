import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { MinRole, Resource, ROLE_RANK, Scope, Tenant, Capability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { CommentDto, CreatePlaylistDto, PlaylistItemDto, PlaylistsQuery, UpdatePlaylistDto } from './dto.js';
import { ReplayWorkflowService } from './replay-workflow.service.js';

const userId = (t: TenantStore) => (t.principal?.kind === 'user' ? t.principal.id : undefined);

/** Per-session workflow: seen state and timestamped comments. Reads for every member, writes from the member role. */
@ApiTags('replay')
@Capability('view_replays')
@Resource('sessions')
@Controller('api/v1/projects/:projectId/sessions/:sessionId')
export class SessionWorkflowController {
  constructor(private readonly svc: ReplayWorkflowService) {}

  @ApiOperation({ summary: 'Marks the session as seen by the current user (sent when the replay opens). No-op for API keys and support sessions.' })
  @Post('view')
  @MinRole('viewer') @Scope('read') // reading a replay is enough: the row only records who looked at it
  @HttpCode(204)
  async view(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('sessionId') sid: string) {
    const u = userId(t);
    if (u && !t.principal?.support) await this.svc.markViewed(t.orgId!, pid, sid, u);
  }

  @ApiOperation({ summary: 'Comments of the session, by offset: [{ id, offsetMs, text, author: { id, name }, createdAt }]' })
  @Get('comments')
  comments(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('sessionId') sid: string) {
    return this.svc.comments(t.orgId!, pid, sid);
  }

  @ApiOperation({ summary: 'Adds a comment at offsetMs (ms from the replay origin)' })
  @Post('comments')
  addComment(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('sessionId') sid: string, @Body() d: CommentDto) {
    return this.svc.addComment(t.orgId!, pid, sid, userId(t), d);
  }

  @ApiOperation({ summary: 'Deletes a comment (its author, or an admin)' })
  @Delete('comments/:commentId')
  @HttpCode(204)
  async removeComment(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('sessionId') sid: string, @Param('commentId', ParseUUIDPipe) id: string) {
    await this.svc.removeComment(t.orgId!, pid, sid, id, { userId: userId(t), admin: ROLE_RANK[t.role ?? 'viewer'] >= ROLE_RANK.admin });
  }
}

/** Playlists of a project: saved filters, or manual collections of sessions. */
@ApiTags('replay')
@Capability('view_replays')
@Resource('sessions')
@Controller('api/v1/projects/:projectId/session-playlists')
export class PlaylistsController {
  constructor(private readonly svc: ReplayWorkflowService) {}

  @ApiOperation({ summary: 'Playlists, newest first: [{ id, name, kind, filters, sessionCount, contains? }]' })
  @Get()
  list(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Query() q: PlaylistsQuery) { return this.svc.playlists(t.orgId!, pid, q.sessionId); }

  @Post()
  create(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Body() d: CreatePlaylistDto) { return this.svc.createPlaylist(t.orgId!, pid, userId(t), d); }

  @Patch(':id')
  update(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdatePlaylistDto) {
    return this.svc.updatePlaylist(t.orgId!, pid, id, d);
  }

  @Delete(':id') @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id', ParseUUIDPipe) id: string) { await this.svc.removePlaylist(t.orgId!, pid, id); }

  @ApiOperation({ summary: 'Adds a session to a collection (idempotent)' })
  @Post(':id/items') @HttpCode(204)
  async addItem(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id', ParseUUIDPipe) id: string, @Body() d: PlaylistItemDto) {
    await this.svc.addItem(t.orgId!, pid, id, d.sessionId, userId(t));
  }

  @Delete(':id/items/:sessionId') @HttpCode(204)
  async removeItem(@Tenant() t: TenantStore, @Param('projectId') pid: string, @Param('id', ParseUUIDPipe) id: string, @Param('sessionId') sid: string) {
    await this.svc.removeItem(t.orgId!, pid, id, sid);
  }
}
