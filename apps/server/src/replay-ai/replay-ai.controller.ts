import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { Resource, Tenant } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { ReplayAiService } from './replay-ai.service.js';

export class GenerateSummaryDto {
  @ApiPropertyOptional({ enum: ['fr', 'en'], default: 'en', description: 'Language of the summary' }) @IsOptional() @IsIn(['fr', 'en']) lang?: 'fr' | 'en';
}

/** AI summary of one session: GET reads the stored one, POST (members) generates or regenerates it. */
@ApiTags('replay')
@Resource('sessions')
@Controller('api/v1/projects/:projectId/sessions/:sessionId/ai-summary')
export class ReplayAiController {
  constructor(private readonly ai: ReplayAiService) {}

  @ApiOperation({ summary: '{ status: not_configured | none | ready, summary? }' })
  @Get()
  get(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    return this.ai.get(t.orgId!, projectId, sessionId);
  }

  @ApiOperation({ summary: 'Generates or regenerates the summary from the session events (rate-limited per project; 429 with Retry-After)' })
  @Post()
  @HttpCode(200)
  generate(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string, @Body() dto: GenerateSummaryDto) {
    return this.ai.generate(t.orgId!, projectId, sessionId, dto.lang);
  }
}
