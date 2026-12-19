import { Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Length, ValidateIf } from 'class-validator';
import { Capability, MinRole, Tenant } from '@sheeptrack/server/auth/decorators.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { randomToken, sha256 } from '@sheeptrack/server/core/crypto.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import { billingLockKey } from '@sheeptrack/server/billing/entitlements.service.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { GROUP_ROLES, type GroupRole } from './scim-roles.js';
import { TOKEN_PREFIX } from './scim.guard.js';
import { ScimService } from './scim.service.js';

export class CreateScimTokenDto {
  @ApiProperty({ example: 'Okta' }) @IsString() @Length(1, 80) name: string;
}

export class ScimSettingsDto {
  @ApiProperty({ enum: GROUP_ROLES }) @IsIn(GROUP_ROLES) defaultRole: GroupRole;
}

export class ScimGroupRoleDto {
  @ApiPropertyOptional({ enum: GROUP_ROLES, nullable: true, description: 'null: the group gives no role' })
  @IsOptional() @ValidateIf((o: ScimGroupRoleDto) => o.role !== null) @IsIn(GROUP_ROLES) role: GroupRole | null;
}

/** Active tokens per organization: one per identity provider, plus room to rotate. */
const MAX_TOKENS = 10;
const ACTIVITY = 25;

type Actor = { kind: 'token' | 'user'; name: string | null } | { kind: 'system'; name: null };

/** Who acted, from the audit actor: a SCIM token (`scim:<id>`) by its name, a member (`user:<id>`) by e-mail, else the system. */
function actorOf(actor: string, tokenNames: Map<string, string>, emails: Map<string, string>): Actor {
  if (actor.startsWith('scim:')) return { kind: 'token', name: tokenNames.get(actor.slice(5)) ?? null };
  if (actor.startsWith('user:')) return { kind: 'user', name: emails.get(actor.slice(5)) ?? null };
  return { kind: 'system', name: null };
}

/**
 * Organization > SSO / Provisioning (module `scim`): tokens, the base URL, the role of each group and recent SCIM activity. Admins read,
 * owners change (sessions only, not during a support session). Creating a token and mapping roles need the module; revoking a token stays
 * open without it, like removing SSO, so an organization can always shut provisioning off.
 */
@ApiTags('scim')
@Capability('manage_organization')
@Controller('api/v1/organizations/:orgId/scim')
export class ScimAdminController {
  constructor(
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly scim: ScimService,
    @Inject(MODULE_GATE) private readonly gate: ModuleGate,
  ) {}

  /** Role changes of many members: the same lock as the SCIM writes (ScimService.write), so the two never interleave on a member. */
  private lock(tx: Tx, orgId: string) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${billingLockKey(orgId)}))`;
  }

  private owner(t: TenantStore) {
    if (t.principal?.support) throw new ForbiddenException('Not available during a support session');
    if (t.principal?.kind !== 'user') throw new ForbiddenException('Sessions only');
  }

  @MinRole('admin')
  @Get()
  async get(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    if (t.principal?.kind !== 'user') throw new ForbiddenException('Sessions only');
    const [moduleActive, data] = await Promise.all([
      this.gate.has(orgId, 'scim'),
      this.prisma.withOrg(orgId, async (tx) => {
        const [config, tokens, groups, active, inactive, activity] = await Promise.all([
          tx.scimConfig.findUnique({ where: { organizationId: orgId } }),
          tx.scimToken.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: 'desc' } }),
          tx.scimGroup.findMany({ where: { organizationId: orgId }, orderBy: { displayName: 'asc' }, include: { _count: { select: { members: true } } } }),
          tx.scimUser.count({ where: { organizationId: orgId, active: true } }),
          tx.scimUser.count({ where: { organizationId: orgId, active: false } }),
          tx.auditLog.findMany({ where: { organizationId: orgId, action: { startsWith: 'scim.' } }, orderBy: { ts: 'desc' }, take: ACTIVITY }),
        ]);
        return { config, tokens, groups, active, inactive, activity };
      }),
    ]);
    // Who acted, in words: the token's name (revoked ones included, they are history), or the member's e-mail.
    const tokenNames = new Map(data.tokens.map((k) => [k.id, k.name]));
    const userIds = [...new Set(data.activity.map((a) => a.actor).filter((a) => a.startsWith('user:')).map((a) => a.slice(5)))];
    const emails = new Map(userIds.length ? (await this.prisma.user.findMany({ where: { id: { in: userIds }, memberships: { some: { organizationId: orgId } } }, select: { id: true, email: true } })).map((u) => [u.id, u.email]) : []);
    return {
      moduleActive,
      baseUrl: ScimService.baseUrl(orgId),
      defaultRole: data.config?.defaultRole ?? 'member',
      tokens: data.tokens.filter((k) => !k.revokedAt).map(({ id, name, prefix, createdAt, lastUsedAt }) => ({ id, name, prefix, createdAt, lastUsedAt })),
      groups: data.groups.map((g) => ({ id: g.id, displayName: g.displayName, role: g.role, members: g._count.members })),
      users: { active: data.active, inactive: data.inactive },
      activity: data.activity.map((a) => {
        const m = (a.metadata ?? {}) as Record<string, unknown>;
        const by = actorOf(a.actor, tokenNames, emails);
        const subject = [m.userName, m.email, m.displayName, m.name].find((x): x is string => typeof x === 'string') ?? null;
        const detail = a.action === 'scim.user.role' || a.action === 'scim.group.map' || a.action === 'scim.settings' ? { from: m.from ?? null, to: m.to ?? null } : undefined;
        return { id: a.id, ts: a.ts, action: a.action, by, subject, ...(detail ? { detail } : {}) };
      }),
    };
  }

  /** The secret is returned once, here; only its sha256 is stored. */
  @MinRole('owner')
  @RequireModule('scim')
  @Post('tokens')
  async createToken(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: CreateScimTokenDto) {
    this.owner(t);
    const name = dto.name.trim();
    if (!name) throw new ConflictException('A token needs a name');
    const secret = TOKEN_PREFIX + randomToken(32);
    const row = await this.prisma.withOrg(orgId, async (tx) => {
      if ((await tx.scimToken.count({ where: { organizationId: orgId, revokedAt: null } })) >= MAX_TOKENS) {
        throw new ConflictException(`At most ${MAX_TOKENS} active tokens: revoke one first`);
      }
      const k = await tx.scimToken.create({ data: { organizationId: orgId, name, tokenHash: sha256(secret), prefix: secret.slice(0, TOKEN_PREFIX.length + 4), createdBy: t.principal!.id } });
      await this.audit.log(orgId, t.principal, 'scim.token.create', k.id, { name }, tx);
      return k;
    });
    return { id: row.id, name: row.name, prefix: row.prefix, createdAt: row.createdAt, lastUsedAt: null, token: secret };
  }

  @MinRole('owner')
  @Delete('tokens/:tokenId')
  @HttpCode(204)
  async revokeToken(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('tokenId', ParseUUIDPipe) tokenId: string) {
    this.owner(t);
    await this.prisma.withOrg(orgId, async (tx) => {
      const { count } = await tx.scimToken.updateMany({ where: { id: tokenId, organizationId: orgId, revokedAt: null }, data: { revokedAt: new Date() } });
      if (!count) throw new NotFoundException();
      const k = await tx.scimToken.findUniqueOrThrow({ where: { id: tokenId } });
      await this.audit.log(orgId, t.principal, 'scim.token.revoke', tokenId, { name: k.name }, tx);
    });
  }

  /** Role of provisioned members in no group with a role (once at least one group has one). Applied to them at once. */
  @MinRole('owner')
  @RequireModule('scim')
  @Patch('settings')
  async settings(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: ScimSettingsDto) {
    this.owner(t);
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.lock(tx, orgId);
      const before = await tx.scimConfig.findUnique({ where: { organizationId: orgId } });
      await tx.scimConfig.upsert({ where: { organizationId: orgId }, create: { organizationId: orgId, defaultRole: dto.defaultRole }, update: { defaultRole: dto.defaultRole } });
      await this.audit.log(orgId, t.principal, 'scim.settings', orgId, { from: before?.defaultRole ?? 'member', to: dto.defaultRole }, tx);
      await this.scim.applyRoles(tx, orgId, `user:${t.principal!.id}`);
      return { defaultRole: dto.defaultRole };
    }, { timeout: 60_000 });
  }

  /** Maps a group pushed by the identity provider to a role; members get it at once (scim-roles.ts decides). */
  @MinRole('owner')
  @RequireModule('scim')
  @Patch('groups/:groupId')
  async mapGroup(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('groupId', ParseUUIDPipe) groupId: string, @Body() dto: ScimGroupRoleDto) {
    this.owner(t);
    const role = dto.role ?? null;
    return this.prisma.withOrg(orgId, async (tx) => {
      await this.lock(tx, orgId);
      const g = await tx.scimGroup.findFirst({ where: { id: groupId, organizationId: orgId } });
      if (!g) throw new NotFoundException();
      await tx.scimGroup.update({ where: { id: g.id }, data: { role } });
      await this.audit.log(orgId, t.principal, 'scim.group.map', g.id, { displayName: g.displayName, from: g.role, to: role }, tx);
      await this.scim.applyRoles(tx, orgId, `user:${t.principal!.id}`);
      return { id: g.id, displayName: g.displayName, role };
    }, { timeout: 60_000 });
  }
}
