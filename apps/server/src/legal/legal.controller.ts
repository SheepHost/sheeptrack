import { Body, Controller, ForbiddenException, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Capability, MinRole, NoCapability, NoTenant, Operator, Public, Tenant } from '../auth/decorators.js';
import type { Principal, TenantStore } from '../core/tenant-context.js';
import { AcceptDpaDto, LegalQuery, LegalSettingsDto } from './legal.dto.js';
import { LegalService } from './legal.service.js';

/** A person signed in, not an API key nor a support session: nobody accepts a contract for the customer. */
function person(t: TenantStore): Principal & { kind: 'user' } {
  const p = t.principal;
  if (p?.support) throw new ForbiddenException('Not available during a support session');
  if (p?.kind !== 'user') throw new ForbiddenException('Sessions only');
  return p as Principal & { kind: 'user' };
}

/** The published texts, without login: the site links to them. 404 on an instance that offers no contract. */
@ApiTags('legal')
@Public()
@Controller('api/v1/legal')
export class PublicLegalController {
  constructor(private readonly legal: LegalService) {}

  @Get('dpa')
  @Header('Cache-Control', 'no-cache')
  dpa(@Query() q: LegalQuery) {
    return this.legal.publicDpa(q.lang ?? 'fr');
  }

  @Get('subprocessors')
  @Header('Cache-Control', 'no-cache')
  subprocessors() {
    return this.legal.publicSubprocessors();
  }
}

/** Organization settings > Contracts and privacy. Admins read; only an owner accepts, as the agreement itself says (section 2). */
@ApiTags('organizations')
@Controller('api/v1/organizations/:orgId/dpa')
export class OrgDpaController {
  constructor(private readonly legal: LegalService) {}

  @MinRole('admin')
  @Capability('manage_organization')
  @Get()
  get(@Param('orgId') orgId: string) {
    return this.legal.forOrganization(orgId);
  }

  /** For the banner and the first project: is there something to accept? Every member may know it, the texts stay with the admins. */
  @NoCapability()
  @Get('status')
  status(@Param('orgId') orgId: string) {
    return this.legal.statusOf(orgId);
  }

  @NoCapability()
  @MinRole('owner')
  @Post('acceptances')
  accept(@Tenant() t: TenantStore, @Param('orgId') orgId: string, @Body() dto: AcceptDpaDto) {
    return this.legal.accept(orgId, person(t), t.role!, dto);
  }

  /** One acceptance with its text: the printable signed copy. */
  @MinRole('admin')
  @Capability('manage_organization')
  @Get('acceptances/:acceptanceId')
  acceptance(@Param('orgId') orgId: string, @Param('acceptanceId', ParseUUIDPipe) id: string) {
    return this.legal.acceptance(orgId, id);
  }

  /** The exact file that was accepted, byte for byte: its SHA-256 is the one recorded. */
  @MinRole('admin')
  @Capability('manage_organization')
  @Get('acceptances/:acceptanceId/text')
  async text(@Param('orgId') orgId: string, @Param('acceptanceId', ParseUUIDPipe) id: string, @Res() res: Response) {
    const a = await this.legal.acceptance(orgId, id);
    const name = `dpa-${a.version.replace(/[^\w.-]+/g, '-')}-${a.language}.md`;
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8').setHeader('Content-Disposition', `attachment; filename="${name}"`).setHeader('Cache-Control', 'no-store');
    res.end(Buffer.from(a.text, 'utf8'));
  }
}

/** Administration > Contracts (instance operator): is the agreement offered, the date announced to accept it, and what the files hold. */
@ApiTags('operator')
@NoTenant()
@Operator()
@Controller('api/v1/operator/legal')
export class OperatorLegalController {
  constructor(private readonly legal: LegalService) {}

  @Get()
  status() {
    return this.legal.status();
  }

  @Patch()
  update(@Tenant() t: TenantStore, @Body() dto: LegalSettingsDto) {
    return this.legal.updateSettings(person(t), dto);
  }
}
