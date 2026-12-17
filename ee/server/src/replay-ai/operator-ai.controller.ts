import { Body, Controller, ForbiddenException, Get, Patch } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import { NoTenant, Operator, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { usagePeriod } from '@sheeptrack/server/core/usage.service.js';
import { DEFAULT_MONTHLY_CAP, MAX_MONTHLY_CAP, ReplayAiService, USAGE_METRIC } from './replay-ai.service.js';

export class AiSettingsDto {
  @ApiProperty({ minimum: 0, maximum: MAX_MONTHLY_CAP, description: 'Summaries each organization may generate per UTC month (0 = none)' })
  @IsInt() @Min(0) @Max(MAX_MONTHLY_CAP) summariesPerMonth: number;
}

/**
 * Administration > AI summaries (instance operator): whether the instance key is set, the model, the monthly cap per organization and
 * how many summaries all organizations generated this month. The key itself lives in the environment and is never returned.
 */
@ApiTags('operator')
@NoTenant()
@Operator()
@Controller('api/v1/operator/ai-summaries')
export class OperatorAiController {
  constructor(private readonly prisma: PrismaService, private readonly ai: ReplayAiService) {}

  @Get()
  async status() {
    const period = usagePeriod();
    // operator_usage() is the SECURITY DEFINER reader of org_usage across organizations (row-level security otherwise).
    const rows = await this.prisma.$queryRaw<{ total: bigint | null; orgs: bigint }[]>`
      SELECT sum(value) AS total, count(*) FILTER (WHERE value > 0) AS orgs FROM operator_usage(${period}) WHERE metric = ${USAGE_METRIC}`;
    const s = await this.prisma.aiReplaySettings.findUnique({ where: { id: 'default' } });
    return {
      configured: this.ai.configured,
      model: this.ai.runner?.model ?? null,
      summariesPerMonth: s?.summariesPerMonth ?? DEFAULT_MONTHLY_CAP,
      updatedAt: s?.updatedAt ?? null,
      period,
      usedThisMonth: Number(rows[0]?.total ?? 0),
      organizationsThisMonth: Number(rows[0]?.orgs ?? 0),
    };
  }

  @Patch()
  async update(@Tenant() t: TenantStore, @Body() dto: AiSettingsDto) {
    const p = t.principal;
    if (p?.kind !== 'user') throw new ForbiddenException(); // the global guard already checked @Operator(): this only narrows the type
    const before = await this.prisma.aiReplaySettings.findUnique({ where: { id: 'default' }, select: { summariesPerMonth: true } });
    await this.prisma.aiReplaySettings.upsert({
      where: { id: 'default' },
      create: { id: 'default', summariesPerMonth: dto.summariesPerMonth },
      update: { summariesPerMonth: dto.summariesPerMonth, updatedAt: new Date() },
    });
    await this.prisma.operatorAudit.create({
      data: { actor: `user:${p.id}`, action: 'operator.ai_summaries.settings', target: null, metadata: { summariesPerMonth: dto.summariesPerMonth, before: before?.summariesPerMonth ?? null } },
    });
    return this.status();
  }
}
