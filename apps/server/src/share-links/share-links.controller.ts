import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { Public, Resource, Tenant, Capability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { SessionsQuery } from '../replay/dto.js';
import { sendChunk } from '../replay/replay.controller.js';
import { ReplayService } from '../replay/replay.service.js';
import { CreateShareLinkDto, UnlockShareLinkDto } from './dto.js';
import { ShareLinksService } from './share-links.service.js';

/** Link management (FR-PRJ-10, UC7). */
@ApiTags('share-links')
@Capability('view_replays') // a share link opens replays to anyone holding it
@Resource('sharing')
@Controller('api/v1/projects/:projectId/share-links')
export class ShareLinksController {
  constructor(private readonly links: ShareLinksService) {}

  @ApiOperation({ summary: 'Creates a read-only link to a session or the project. The token is in the response only once.' })
  @Capability('view_personal_data') // the shared sessions come with their user ids and raw events, to anyone holding the link
  @Post()
  create(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: CreateShareLinkDto) {
    return this.links.create(t, projectId, dto);
  }

  @ApiOperation({ summary: 'Links of the project (without tokens), with status active, expired or revoked' })
  @Get()
  list(@Tenant() t: TenantStore, @Param('projectId') projectId: string) {
    return this.links.list(t, projectId);
  }

  @ApiOperation({ summary: 'Revokes a link at once' })
  @Delete(':linkId')
  @HttpCode(204)
  revoke(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('linkId') linkId: string) {
    return this.links.revoke(t, projectId, linkId);
  }
}

/**
 * Public, read-only access through a share token: nothing but the shared resource is reachable (session metadata, events, chunks).
 * Unknown, revoked and expired tokens all answer 404; rate limited per IP.
 */
@ApiTags('share')
@Public()
@Controller('api/v1/share/:token')
export class PublicShareController {
  constructor(private readonly links: ShareLinksService, private readonly replay: ReplayService) {}

  private async open(req: Request, res: Response, token: string, sessionId?: string) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const link = await this.links.resolve(req, token);
    this.links.assertUnlocked(req, link); // before anything of the link, even its kind, leaves
    if (sessionId !== undefined && !ShareLinksService.allows(link, sessionId)) throw new NotFoundException();
    return link;
  }

  @ApiOperation({ summary: 'Checks the password of a protected link. Returns a grant to send in the X-Share-Unlock header of the other routes (401 wrong_password, 429 after too many tries).' })
  @Post('unlock')
  @HttpCode(200)
  async unlock(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('token') token: string, @Body() dto: UnlockShareLinkDto) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Referrer-Policy', 'no-referrer');
    return this.links.unlock(req, token, dto.password);
  }

  @ApiOperation({ summary: 'Link info; for a replay link also the session: { kind, projectId, expiresAt, hasPassword, session?, events? }. 401 password_required until unlocked.' })
  @Get()
  async info(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('token') token: string) {
    const l = await this.open(req, res, token);
    const base = { kind: l.targetKind, projectId: l.projectId, expiresAt: l.expiresAt, hasPassword: l.passwordHash !== null };
    return l.targetKind === 'replay' ? { ...base, ...(await this.replay.detail(l.organizationId, l.projectId, l.targetId!, { share: true })) } : base;
  }

  @ApiOperation({ summary: 'Project links only: the session list (same filters as the admin list)' })
  @Get('sessions')
  async sessions(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('token') token: string, @Query() q: SessionsQuery) {
    const l = await this.open(req, res, token);
    if (l.targetKind !== 'project') throw new NotFoundException();
    // Playlists, the seen state, the cohorts and who is on the site right now belong to the members of the project, not to link holders.
    return this.replay.list(l.organizationId, l.projectId, { ...q, playlist: undefined, viewed: undefined, live: undefined, cohortIds: undefined, excludeCohortIds: undefined });
  }

  @Get('sessions/:sessionId')
  async session(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('token') token: string, @Param('sessionId') sessionId: string) {
    const l = await this.open(req, res, token, sessionId);
    return this.replay.detail(l.organizationId, l.projectId, sessionId, { share: true });
  }

  @ApiOperation({ summary: 'Chunk index: [{ seq, kind, bytes, firstTs, lastTs }]' })
  @Get('sessions/:sessionId/replay')
  async chunks(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('token') token: string, @Param('sessionId') sessionId: string) {
    const l = await this.open(req, res, token, sessionId);
    return this.replay.chunks(l.organizationId, l.projectId, sessionId);
  }

  @ApiOperation({ summary: 'One gzip chunk relayed from S3' })
  @Get('sessions/:sessionId/replay/:seq')
  async chunk(@Req() req: Request, @Res() res: Response, @Param('token') token: string, @Param('sessionId') sessionId: string, @Param('seq') seq: string) {
    const l = await this.open(req, res, token, sessionId);
    await sendChunk(this.replay, res, l.organizationId, l.projectId, sessionId, seq, 'no-store');
  }
}
