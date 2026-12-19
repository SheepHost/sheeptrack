import { Body, Controller, Delete, HttpCode, Param, Put } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { MinRole, Tenant, Capability } from '@sheeptrack/server/auth/decorators.js';
import { EXTENDED_REPLAY_MAX_DAYS, EXTENDED_REPLAY_MIN_DAYS } from '@sheeptrack/server/retention/replay-retention.js';

export class ExtendedReplayDto {
  @ApiProperty({ minimum: EXTENDED_REPLAY_MIN_DAYS, maximum: EXTENDED_REPLAY_MAX_DAYS, description: 'Days of replay kept for this project, beyond the base maximum of 90' })
  @IsInt() @Min(EXTENDED_REPLAY_MIN_DAYS) @Max(EXTENDED_REPLAY_MAX_DAYS) days: number;
}

/**
 * Per-project extended replay retention (paid module `extended_replay`). The duration is stored on the project; the daily retention job
 * in the core uses it only while the organization has the module, so a lapsed subscription falls back to the base duration.
 * Removing the setting stays open to an organization that lost the module.
 */
@ApiTags('projects')
@Capability('manage_project')
@Controller('api/v1/projects/:projectId/extended-replay')
export class ExtendedReplayController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @MinRole('admin')
  @RequireModule('extended_replay')
  @Put()
  async set(@Tenant() t: TenantStore, @Param('projectId') projectId: string, @Body() dto: ExtendedReplayDto) {
    return this.write(t, projectId, dto.days);
  }

  @MinRole('admin')
  @Delete()
  @HttpCode(200)
  async clear(@Tenant() t: TenantStore, @Param('projectId') projectId: string) {
    return this.write(t, projectId, null);
  }

  private async write(t: TenantStore, projectId: string, days: number | null) {
    const p = await this.prisma.project.update({ where: { id: projectId }, data: { retentionReplayExtendedDays: days, retentionReplayExtendedLostAt: null }, select: { id: true, retentionReplayDays: true, retentionReplayExtendedDays: true } });
    await this.audit.log(t.orgId!, t.principal, days === null ? 'project.extended_replay.clear' : 'project.extended_replay.set', projectId, { days });
    return p;
  }
}
