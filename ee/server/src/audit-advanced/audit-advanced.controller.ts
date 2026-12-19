import { BadRequestException, Controller, Get, HttpException, Param, Query, Res } from '@nestjs/common';
import { ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { MinRole, Tenant, Capability } from '@sheeptrack/server/auth/decorators.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { AuditRetention } from './audit-retention.policy.js';
import {
  CSV_HEADER, DEFAULT_PAGE, EXPORT_PAGE, MAX_PAGE, csvLine, decodeCursor, encodeCursor, ndjsonLine, pageSql, parseDate, view,
  type AuditFilters, type AuditRow, type Cursor,
} from './audit-query.js';

export class AuditFilterDto {
  @ApiPropertyOptional({ description: 'Exact actor, e.g. user:<uuid>, api_key:<uuid> or system' }) @IsOptional() @IsString() @MaxLength(200) actor?: string;
  @ApiPropertyOptional({ description: 'Exact action, or a prefix ending with * (member.*)' }) @IsOptional() @IsString() @MaxLength(200) action?: string;
  @ApiPropertyOptional({ description: 'Exact target' }) @IsOptional() @IsString() @MaxLength(300) target?: string;
  @ApiPropertyOptional({ description: 'Text contained in the target (case-insensitive)' }) @IsOptional() @IsString() @MaxLength(200) q?: string;
  @ApiPropertyOptional({ description: 'ISO 8601, entries at or after this instant' }) @IsOptional() @IsString() @MaxLength(40) from?: string;
  @ApiPropertyOptional({ description: 'ISO 8601, entries strictly before this instant' }) @IsOptional() @IsString() @MaxLength(40) to?: string;
}

export class AuditSearchDto extends AuditFilterDto {
  @ApiPropertyOptional({ default: DEFAULT_PAGE, maximum: MAX_PAGE }) @IsOptional() @Matches(/^[1-9]\d{0,2}$/) limit?: string;
  @ApiPropertyOptional({ description: 'nextCursor of the previous page' }) @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}

export class AuditExportDto extends AuditFilterDto {
  @ApiPropertyOptional({ enum: ['csv', 'ndjson'], default: 'csv' }) @IsOptional() @IsIn(['csv', 'ndjson']) format?: 'csv' | 'ndjson';
}

function filtersOf(q: AuditFilterDto): AuditFilters {
  const from = parseDate('from', q.from), to = parseDate('to', q.to);
  if (from && to && from >= to) throw new BadRequestException('from must be before to');
  return { actor: q.actor || undefined, action: q.action || undefined, target: q.target || undefined, q: q.q?.trim() || undefined, from, to };
}

const clean = (f: AuditFilters) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]));

/** Organizations with an export running: one at a time each. */
const exporting = new Set<string>();
const BOM = String.fromCodePoint(0xfeff);

/**
 * Advanced audit log (module `audit_log_advanced`): filters, keyset pagination and streamed export on top of the free
 * `GET /organizations/:orgId/audit`. The same table, the same row-level security: nothing here reads another organization.
 */
@ApiTags('organizations')
@MinRole('admin')
@Capability('manage_organization')
@RequireModule('audit_log_advanced')
@Controller('api/v1/organizations/:orgId/audit')
export class AuditAdvancedController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly retention: AuditRetention) {}

  @Get('search')
  async search(@Param('orgId') orgId: string, @Query() q: AuditSearchDto) {
    const filters = filtersOf(q), cursor = decodeCursor(q.cursor), limit = q.limit ? Number(q.limit) : DEFAULT_PAGE;
    if (limit > MAX_PAGE) throw new BadRequestException(`limit must be at most ${MAX_PAGE}`);
    const rows = await this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<AuditRow[]>(pageSql(orgId, filters, cursor, limit + 1)));
    const items = rows.slice(0, limit);
    return { items: items.map(view), nextCursor: rows.length > limit ? encodeCursor(items[items.length - 1]) : null };
  }

  /** How long this organization's entries are kept, so the dashboard can say it. `days` 0 = forever. */
  @Get('retention')
  async policy(@Param('orgId') orgId: string) {
    return { days: await this.retention.daysFor(orgId), baseDays: this.retention.baseDays };
  }

  /** The whole matching log, newest first, written page by page: memory stays flat whatever its size. */
  @Capability('export_data')
  @Get('export')
  async export(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Query() q: AuditExportDto, @Res() res: ServerResponse) {
    const filters = filtersOf(q), format = q.format ?? 'csv';
    if (exporting.has(orgId)) throw new HttpException({ statusCode: 429, error: 'export_in_progress', message: 'An export of this audit log is already running' }, 429);
    exporting.add(orgId);
    try {
      const readPage = (cursor?: Cursor) => this.prisma.withOrg(orgId, (tx) => tx.$queryRaw<AuditRow[]>(pageSql(orgId, filters, cursor, EXPORT_PAGE)));
      // The first page is read before any header goes out: a failure here is a plain error answer, not a cut file.
      let rows = await readPage();
      await this.audit.log(orgId, t.principal, 'audit.export', format, { filters: clean(filters) });
      const line = format === 'csv' ? csvLine : ndjsonLine;
      async function* body() {
        if (format === 'csv') yield BOM + CSV_HEADER; // spreadsheets read the accents as UTF-8
        for (;;) {
          for (const r of rows) yield line(r);
          if (rows.length < EXPORT_PAGE) return;
          const last = rows[rows.length - 1];
          rows = await readPage({ ts: last.ts_raw, id: last.id });
        }
      }
      const day = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/x-ndjson; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="audit-log-${day}.${format}"`)
        .setHeader('Cache-Control', 'no-store');
      // Headers are out: a failure can only cut the connection (pipeline destroys both ends), which the client sees as an incomplete download.
      await pipeline(Readable.from(body()), res).catch(() => undefined);
    } finally {
      exporting.delete(orgId);
    }
  }
}
