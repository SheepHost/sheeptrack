import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { MinRole, Tenant, Capability } from '../auth/decorators.js';
import type { TenantStore } from '../core/tenant-context.js';
import { ConsentService } from './consent.service.js';
import { LogsQuery, UpdateConsentDto } from './dto.js';

/** Consent banner administration (FR-UI-09, FR-CMP-05/06/09). Administrators only. */
@ApiTags('consent')
@MinRole('admin')
@Capability('manage_project')
@Controller('api/v1/projects/:projectId/consent')
export class ConsentController {
  constructor(private readonly consent: ConsentService) {}

  @ApiOperation({ summary: '{ draft, published, working, templates, versions }: working is what the editor starts from (draft, else published, else defaults), templates the ready-made texts by language' })
  @Get()
  get(@Param('projectId') projectId: string) {
    return this.consent.get(projectId);
  }

  @ApiOperation({ summary: 'Saves the draft (categories, texts per language, settings); only the sent parts change' })
  @Put()
  save(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: UpdateConsentDto) {
    return this.consent.saveDraft(t, projectId, dto);
  }

  @ApiOperation({ summary: 'Publishes the draft as the next version; served by GET /i/v1/config at once' })
  @Post('publish')
  @HttpCode(200)
  publish(@Tenant() t: TenantStore, @Param('projectId') projectId: string) {
    return this.consent.publish(t, projectId);
  }

  @ApiOperation({ summary: 'Consent journal (append-only proof), filtered, newest first: { items, nextCursor }' })
  @Capability('view_personal_data')
  @Get('logs')
  logs(@Param('projectId') projectId: string, @Query() q: LogsQuery) {
    return this.consent.logs(projectId, q);
  }

  @ApiOperation({ summary: 'CSV export of the journal (same filters, 100 000 rows at most, `X-Export-Truncated: true` when there were more); audited' })
  @Capability('view_personal_data') @Capability('export_data')
  @Get('logs/export')
  async export(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Query() q: LogsQuery, @Res() res: Response) {
    const { csv, truncated } = await this.consent.exportCsv(t, projectId, q);
    if (truncated) res.setHeader('X-Export-Truncated', 'true'); // more rows matched than the 100 000 exported: narrow the filters and export again
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="consent-log.csv"');
    res.send(csv);
  }
}
