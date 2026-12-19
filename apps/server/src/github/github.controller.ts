import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put, Req, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeEndpoint, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { MinRole, Public, Resource, Tenant, Capability, NoCapability } from '../auth/decorators.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { TenantStore } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { GithubSettingsDto } from './dto.js';
import { GithubService } from './github.service.js';

/** Bad webhook signatures per IP: 1 per second, burst 30. Valid deliveries never take a token, so they are never refused. */
const BAD_SIG_RATE = 1;
const BAD_SIG_BURST = 30;

/** Per-project GitHub link (admin) and "create a GitHub issue" from an error. */
@ApiTags('github')
@Controller('api/v1/projects/:projectId')
export class GithubController {
  constructor(private readonly github: GithubService) {}

  @MinRole('admin') @Capability('manage_project') @Get('github') @ApiExcludeEndpoint()
  settings(@Tenant() t: TenantStore, @Param('projectId') projectId: string) {
    return this.github.settings(t, projectId);
  }

  @MinRole('admin') @Capability('manage_project') @Put('github') @ApiExcludeEndpoint()
  connect(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: GithubSettingsDto) {
    return this.github.connect(t, projectId, dto);
  }

  @MinRole('admin') @Capability('manage_project') @Delete('github') @HttpCode(204) @ApiExcludeEndpoint()
  async disconnect(@Tenant() t: TenantStore, @Param('projectId') projectId: string) {
    await this.github.disconnect(t, projectId);
  }

  @NoCapability()
  @ApiOperation({ summary: 'Suspect commit of an error: { commit: { sha, authorLogin, message (first line), committedAt, url } | null, reason, frame } from the blame of its top in-app frame at the release ref in the linked repository' })
  @Resource('errors') @Get('issues/:issueId/suspect-commit')
  suspectCommit(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('issueId') issueId: string) {
    return this.github.suspectCommit(t, projectId, issueId);
  }

  @ApiOperation({ summary: 'Open a GitHub issue for an error in the linked repository (returns the issue with githubIssueNumber and githubIssueUrl; the existing one when already linked)' })
  @Resource('errors') @Capability('manage_issues') @Post('issues/:issueId/github') @HttpCode(200)
  createIssue(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('issueId') issueId: string) {
    return this.github.createForIssue(t, projectId, issueId);
  }
}

/** GitHub webhook of one project (issues, release, ping), signed with the project's secret. The raw body is kept by app.ts. */
@Controller('api/v1/github')
export class GithubWebhookController {
  // Keyed by client IP: self-cleaning (RateLimiter drops full buckets).
  private readonly limiter = new RateLimiter();
  /** IP → until when it is refused outright: a throttled sender costs no project lookup, transaction or HMAC. */
  private readonly blocked = new Map<string, number>();

  constructor(private readonly github: GithubService) {}

  @Public() @Post('webhook/:projectId') @HttpCode(204) @ApiExcludeEndpoint()
  async webhook(@Req() req: Request, @Param('projectId') projectId: string, @Headers('x-github-event') event?: string,
    @Headers('x-hub-signature-256') signature?: string, @Headers('content-type') contentType?: string) {
    const ip = req.ip ?? '', now = Date.now();
    const until = this.blocked.get(ip);
    if (until !== undefined) {
      if (until > now) throw new TooManyRequestsException(Math.ceil((until - now) / 1000));
      this.blocked.delete(ip);
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (await this.github.webhook(projectId, raw, { event, signature, contentType })) return;
    // Unknown project, no link or bad signature: the same 401, no detail. Only these count toward the per-IP limit.
    const wait = this.limiter.take(`gh-webhook:${ip}`, BAD_SIG_RATE, BAD_SIG_BURST, now);
    if (!wait) throw new UnauthorizedException();
    if (this.blocked.size >= 10_000) for (const [k, t] of this.blocked) if (t <= now) this.blocked.delete(k); // bounded: expired entries go
    this.blocked.set(ip, now + wait * 1000);
    throw new TooManyRequestsException(wait);
  }
}
