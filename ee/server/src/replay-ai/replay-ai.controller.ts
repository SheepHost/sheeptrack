import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { Resource, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { ReplayAiService } from './replay-ai.service.js';

const str = { type: 'string' };
const num = { type: 'number' };
/** Answer of both routes: the summary only when status is "ready". */
const SUMMARY_STATE = {
  type: 'object',
  required: ['status'],
  properties: {
    status: { type: 'string', enum: ['not_configured', 'none', 'ready'], description: 'not_configured: the organization has no AI credential; none: no summary yet' },
    summary: {
      type: 'object',
      required: ['sessionId', 'model', 'createdAt', 'summary', 'intent', 'outcome', 'frictions', 'reproSteps', 'segments'],
      properties: {
        sessionId: str, model: str, createdAt: { type: 'string', format: 'date-time' },
        summary: str, intent: str, outcome: { type: 'string', enum: ['success', 'failure', 'unclear'] },
        frictions: { type: 'array', items: { type: 'object', required: ['t', 'text'], properties: { t: num, text: str } } },
        reproSteps: { type: 'array', items: str },
        segments: { type: 'array', items: { type: 'object', required: ['startMs', 'endMs', 'tone', 'label'], properties: { startMs: num, endMs: num, tone: { type: 'string', enum: ['good', 'bad', 'neutral'] }, label: str } } },
      },
    },
  },
};

export class GenerateSummaryDto {
  @ApiPropertyOptional({ enum: ['fr', 'en'], default: 'en', description: 'Language of the summary' }) @IsOptional() @IsIn(['fr', 'en']) lang?: 'fr' | 'en';
}

/** AI summary of one session: GET reads the stored one, POST (members) generates or regenerates it. */
@ApiTags('replay')
@Resource('sessions')
@RequireModule('ai_replay')
@Controller('api/v1/projects/:projectId/sessions/:sessionId/ai-summary')
export class ReplayAiController {
  constructor(private readonly ai: ReplayAiService) {}

  @ApiOperation({ summary: '{ status: not_configured | none | ready, summary? }' })
  @ApiResponse({ status: 200, description: 'The stored summary, or why there is none', schema: SUMMARY_STATE })
  @Get()
  get(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string) {
    return this.ai.get(t.orgId!, projectId, sessionId);
  }

  @ApiOperation({ summary: 'Generates or regenerates the summary from the session events (rate-limited per project; 429 with Retry-After)' })
  @ApiResponse({ status: 200, description: 'The new summary, or not_configured when the organization has no AI credential', schema: SUMMARY_STATE })
  @Post()
  @HttpCode(200)
  generate(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Param('sessionId') sessionId: string, @Body() dto: GenerateSummaryDto) {
    return this.ai.generate(t.orgId!, projectId, sessionId, dto.lang);
  }
}
