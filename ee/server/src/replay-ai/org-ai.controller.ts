import { BadRequestException, Body, Controller, Delete, Get, Header, HttpCode, Logger, Param, Put } from '@nestjs/common';
import { ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsString, Length } from 'class-validator';
import { config } from '@sheeptrack/server/config.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { encrypt } from '@sheeptrack/server/core/crypto.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { MinRole, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { ReplayAiService } from './replay-ai.service.js';

export class AiKeyDto {
  @ApiProperty({ description: 'Anthropic API key (sk-ant-…)' }) @IsString() @Length(20, 300) apiKey: string;
}

/** Anthropic answers 401 for an unknown or revoked key; listing models costs nothing. */
export async function checkAnthropicKey(apiKey: string, fetchFn: typeof fetch = fetch): Promise<'ok' | 'invalid' | 'unreachable'> {
  try {
    const r = await fetchFn('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10_000),
    });
    if (r.status === 401 || r.status === 403) return 'invalid';
    return r.ok ? 'ok' : 'unreachable';
  } catch { return 'unreachable'; }
}

/**
 * Organization > AI: the organization's own Anthropic API key for the replay summaries. Stored encrypted, never sent back
 * (only its last 4 characters). Without it, the instance credential (ANTHROPIC_API_KEY) is used when there is one.
 */
@ApiTags('organizations')
@Controller('api/v1/organizations/:orgId/ai')
export class OrgAiController {
  private readonly log = new Logger('OrgAi');

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly ai: ReplayAiService) {}

  @MinRole('admin')
  @Get()
  @Header('Cache-Control', 'no-store') // key hint: not kept in the browser history for the next user of the profile
  async status(@Param('orgId') orgId: string) {
    const o = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { aiApiKeyHint: true, aiApiKeySetAt: true } });
    const own = o.aiApiKeySetAt !== null;
    return {
      source: own ? 'organization' : this.ai.instanceConfigured ? 'instance' : null,
      keyHint: own ? o.aiApiKeyHint : null, setAt: o.aiApiKeySetAt, model: config.replayAi.model,
    };
  }

  /** Checked against Anthropic before it is saved: a wrong key is refused with 400 instead of failing every summary later. */
  @MinRole('admin')
  @RequireModule('ai_replay') // reading and removing the key stay open to an organization that lost the module
  @Put('key')
  async setKey(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: AiKeyDto) {
    const apiKey = dto.apiKey.trim();
    if (!/^sk-ant-[A-Za-z0-9_-]+$/.test(apiKey)) throw new BadRequestException({ statusCode: 400, message: 'Not an Anthropic API key (sk-ant-…)', reason: 'format' });
    const check = await checkAnthropicKey(apiKey);
    if (check === 'invalid') throw new BadRequestException({ statusCode: 400, message: 'Anthropic refused this key', reason: 'refused' });
    if (check === 'unreachable') this.log.warn(`Anthropic unreachable while checking the AI key of organization ${orgId}: saved unchecked`);
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.organization.update({
        where: { id: orgId }, data: { aiApiKey: encrypt(apiKey), aiApiKeyHint: apiKey.slice(-4), aiApiKeySetAt: new Date() }, select: { id: true },
      });
      await this.audit.log(orgId, t.principal, 'organization.ai_key.set', orgId, { checked: check === 'ok' }, tx);
    });
    return { ...(await this.status(orgId)), checked: check === 'ok' };
  }

  @MinRole('admin')
  @Delete('key')
  @HttpCode(200)
  async removeKey(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    await this.prisma.withOrg(orgId, async (tx) => {
      await tx.organization.update({ where: { id: orgId }, data: { aiApiKey: null, aiApiKeyHint: null, aiApiKeySetAt: null }, select: { id: true } });
      await this.audit.log(orgId, t.principal, 'organization.ai_key.remove', orgId, {}, tx);
    });
    return this.status(orgId);
  }
}
