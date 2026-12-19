import { Body, Controller, Inject, Delete, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, NotFoundException, Param, Post, Put, Patch } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { MinRole, Tenant, Capability } from '@sheeptrack/server/auth/decorators.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { RequireModule } from '@sheeptrack/server/modules/require-module.js';
import { ssoRedirectUri } from '@sheeptrack/server/auth/oidc.service.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { decrypt, encrypt, randomToken } from '@sheeptrack/server/core/crypto.js';
import { assertPublicUrl } from '@sheeptrack/server/core/ssrf.js';
import { PrismaService } from '@sheeptrack/server/core/prisma.service.js';
import type { TenantStore } from '@sheeptrack/server/core/tenant-context.js';
import { DNS_PREFIX, dnsRecordValue, txtMatches } from './sso.service.js';
import { DomainDto, DomainEnforceDto, SsoConnectionDto } from './sso.dto.js';

const dnsRecord = (domain: string, token: string) => ({ type: 'TXT', name: `${DNS_PREFIX}${domain}`, value: dnsRecordValue(token) });

/**
 * Per-organization OIDC SSO (FR-ORG-09), module `sso` (commercial edition). Setting it up needs the module (PUT, adding or verifying a domain,
 * turning enforcement on); reading it, removing it and turning enforcement off stay open so an organization that lost the module can always
 * unlock itself. Enforcement that was already on stays on without the module (sso-enforcement.provider.ts), and so does SSO sign-in.
 * `moduleActive` in the GET answer tells the dashboard that the setup is frozen.
 * The client secret is AES-256-GCM encrypted at rest (SEC-20) and never returned.
 */
@ApiTags('sso')
@Capability('manage_organization')
@Controller('api/v1/organizations/:orgId/sso')
export class SsoController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, @Inject(MODULE_GATE) private readonly gate: ModuleGate) {}

  private owner(t: TenantStore) {
    if (t.principal?.support) throw new ForbiddenException('Not available during a support session');
    if (t.principal?.kind !== 'user') throw new ForbiddenException('Sessions only');
  }

  /** An operator can still switch SSO off for a plan, whatever the module says (licence or subscription). Every setup route asks; login and removal stay open. */
  private async assertPlanAllowsSso(orgId: string) {
    const org = await this.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { plan: { select: { features: true } } } });
    if ((org.plan?.features as { sso?: boolean } | null)?.sso === false) throw new ForbiddenException('SSO is not included in the plan of this organization');
  }

  @MinRole('admin')
  @Get()
  async get(@Param('orgId') orgId: string) {
    const [c, domains] = await Promise.all([
      this.prisma.ssoConnection.findUnique({ where: { organizationId: orgId } }),
      this.prisma.orgDomain.findMany({ where: { organizationId: orgId }, orderBy: { domain: 'asc' } }),
    ]);
    return {
      moduleActive: await this.gate.has(orgId, 'sso'), // false: SSO still works as configured, but the setup cannot be changed until the module is back
      redirectUri: ssoRedirectUri(), // what the administrator registers at the identity provider
      connection: c && { issuer: c.issuer, clientId: c.clientId, enabled: c.enabled, hasSecret: true },
      domains: domains.map((d) => ({ domain: d.domain, verified: !!d.verifiedAt, ssoEnforced: d.ssoEnforced, dnsRecord: d.verifiedAt ? null : dnsRecord(d.domain, d.verificationToken) })),
    };
  }

  @MinRole('owner')
  @RequireModule('sso')
  @Put()
  async put(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: SsoConnectionDto) {
    this.owner(t);
    await this.assertPlanAllowsSso(orgId);
    let issuer: URL;
    try { issuer = new URL(dto.issuer); } catch { throw new HttpException('issuer must be a URL', HttpStatus.BAD_REQUEST); }
    if (issuer.protocol !== 'https:') throw new HttpException('issuer must use https', HttpStatus.BAD_REQUEST);
    await assertPublicUrl(issuer).catch((e: Error) => { throw new HttpException(`issuer rejected: ${e.message}`, HttpStatus.BAD_REQUEST); });
    const existing = await this.prisma.ssoConnection.findUnique({ where: { organizationId: orgId } });
    if (!existing && !dto.clientSecret) throw new HttpException('clientSecret is required', HttpStatus.BAD_REQUEST);
    const data = { issuer: dto.issuer.replace(/\/+$/, ''), clientId: dto.clientId, enabled: dto.enabled ?? true, ...(dto.clientSecret ? { clientSecretEnc: encrypt(dto.clientSecret) } : {}) };
    if (existing) await this.prisma.ssoConnection.update({ where: { organizationId: orgId }, data });
    else await this.prisma.ssoConnection.create({ data: { organizationId: orgId, issuer: data.issuer, clientId: data.clientId, enabled: data.enabled, clientSecretEnc: data.clientSecretEnc! } });
    await this.audit.log(orgId, t.principal, 'sso.configure', orgId, { issuer: data.issuer, enabled: data.enabled, secretChanged: !!dto.clientSecret });
    return { issuer: data.issuer, clientId: data.clientId, enabled: data.enabled, hasSecret: true };
  }

  @MinRole('owner')
  @Delete()
  @HttpCode(204)
  async remove(@Tenant() t: TenantStore, @Param('orgId') orgId: string) {
    this.owner(t);
    await this.prisma.$transaction([
      this.prisma.orgDomain.updateMany({ where: { organizationId: orgId }, data: { ssoEnforced: false } }), // never leave password login locked without a connection
      this.prisma.ssoConnection.deleteMany({ where: { organizationId: orgId } }),
    ]);
    await this.audit.log(orgId, t.principal, 'sso.remove', orgId);
  }

  // ---- domains (DNS TXT proof) ----
  @MinRole('owner')
  @RequireModule('sso')
  @Post('domains')
  async addDomain(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: DomainDto) {
    this.owner(t);
    await this.assertPlanAllowsSso(orgId);
    const domain = dto.domain.toLowerCase();
    if (await this.prisma.orgDomain.findFirst({ where: { domain, verifiedAt: { not: null } } })) throw new HttpException('Domain already verified by an organization', HttpStatus.CONFLICT);
    const row = await this.prisma.orgDomain.upsert({
      where: { organizationId_domain: { organizationId: orgId, domain } },
      create: { organizationId: orgId, domain, verificationToken: randomToken(16) }, update: {},
    });
    await this.audit.log(orgId, t.principal, 'sso.domain.add', domain);
    return { domain, verified: !!row.verifiedAt, dnsRecord: dnsRecord(domain, row.verificationToken) };
  }

  @MinRole('owner')
  @RequireModule('sso')
  @Post('domains/:domain/verify')
  @HttpCode(200)
  async verify(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('domain') domain: string) {
    this.owner(t);
    await this.assertPlanAllowsSso(orgId);
    const row = await this.prisma.orgDomain.findUnique({ where: { organizationId_domain: { organizationId: orgId, domain: domain.toLowerCase() } } });
    if (!row) throw new NotFoundException();
    if (!row.verifiedAt) {
      if (!(await txtMatches(row.domain, row.verificationToken))) throw new HttpException('TXT record not found yet; DNS can take a while to propagate', HttpStatus.UNPROCESSABLE_ENTITY);
      // The partial unique index decides a race between two organizations proving the same domain.
      await this.prisma.orgDomain.update({ where: { organizationId_domain: { organizationId: orgId, domain: row.domain } }, data: { verifiedAt: new Date() } })
        .catch(() => { throw new HttpException('Domain already verified by an organization', HttpStatus.CONFLICT); });
      await this.audit.log(orgId, t.principal, 'sso.domain.verify', row.domain);
    }
    return { domain: row.domain, verified: true };
  }

  /** Enforcement needs a verified domain and a live connection; it forbids password login for the domain's addresses. */
  @MinRole('owner')
  @Patch('domains/:domain')
  async enforce(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('domain') domain: string, @Body() dto: DomainEnforceDto) {
    this.owner(t);
    const row = await this.prisma.orgDomain.findUnique({ where: { organizationId_domain: { organizationId: orgId, domain: domain.toLowerCase() } } });
    if (!row) throw new NotFoundException();
    if (dto.ssoEnforced) {
      await this.gate.assert(orgId, 'sso');
      await this.assertPlanAllowsSso(orgId);
      const conn = await this.prisma.ssoConnection.findUnique({ where: { organizationId: orgId } });
      if (!row.verifiedAt || !conn?.enabled) throw new HttpException('Verify the domain and enable the SSO connection first', HttpStatus.CONFLICT);
      decrypt(conn.clientSecretEnc); // fails loudly if the stored secret cannot be decrypted (ENCRYPTION_KEY changed)
    }
    await this.prisma.orgDomain.update({ where: { organizationId_domain: { organizationId: orgId, domain: row.domain } }, data: { ssoEnforced: dto.ssoEnforced } });
    // Password sessions of the domain's addresses end now; the owner who flips the switch keeps theirs.
    if (dto.ssoEnforced && !row.ssoEnforced) {
      await this.prisma.user.updateMany({ where: { email: { endsWith: `@${row.domain}` }, id: { not: t.principal!.id } }, data: { sessionVersion: { increment: 1 } } });
    }
    await this.audit.log(orgId, t.principal, 'sso.domain.enforce', row.domain, { ssoEnforced: dto.ssoEnforced });
    return { domain: row.domain, ssoEnforced: dto.ssoEnforced };
  }

  @MinRole('owner')
  @Delete('domains/:domain')
  @HttpCode(204)
  async removeDomain(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Param('domain') domain: string) {
    this.owner(t);
    const { count } = await this.prisma.orgDomain.deleteMany({ where: { organizationId: orgId, domain: domain.toLowerCase() } });
    if (!count) throw new NotFoundException();
    await this.audit.log(orgId, t.principal, 'sso.domain.remove', domain);
  }
}
