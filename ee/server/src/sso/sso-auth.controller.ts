import { Controller, ForbiddenException, Get, Inject, Logger, NotFoundException, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { EntitlementsService } from '@sheeptrack/server/billing/entitlements.service.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import { ipBucket } from '@sheeptrack/server/ingest/guard.lib.js';
import { Public } from '@sheeptrack/server/auth/decorators.js';
import { AuthService, normalizeEmail } from '@sheeptrack/server/auth/auth.service.js';
import { OidcService, implicitLinkAllowed, ssoRedirectUri } from '@sheeptrack/server/auth/oidc.service.js';
import { finishOidc, finishOidcLogin, setOidcState, takeOidcState, type OidcRequest as Request, type OidcResponse as Response } from '@sheeptrack/server/auth/oidc-flow.js';
import { MODULE_GATE, type ModuleGate } from '@sheeptrack/server/modules/gate.js';
import { SsoService } from './sso.service.js';

/**
 * Sign-in through an organization's identity provider (FR-ORG-09), module `sso`. Both routes are refused with 402 `module_required`
 * once the organization no longer has the module; its members sign in with their password then (see sso-enforcement.provider.ts).
 */
@ApiTags('auth')
@Controller('api/v1')
export class SsoAuthController {
  private readonly log = new Logger('OIDC');

  constructor(
    private readonly auth: AuthService, private readonly oidc: OidcService, private readonly sso: SsoService, private readonly prisma: PrismaService,
    private readonly audit: AuditService, private readonly entitlements: EntitlementsService, @Inject(MODULE_GATE) private readonly gate: ModuleGate,
  ) {}

  @Public()
  @Get('auth/sso/login')
  async ssoLogin(@Query('email') email: string | undefined, @Req() req: Request, @Res() res: Response) {
    this.auth.throttle(`sso:${ipBucket(req.ip)}`, 10 / 60, 10);
    const conn = typeof email === 'string' && email.length <= 254 ? await this.sso.forEmail(email) : null;
    if (!conn) throw new NotFoundException('No SSO for this address');
    await this.gate.assert(conn.orgId, 'sso');
    const { url, checks } = await this.oidc.start(conn.client, ssoRedirectUri());
    await setOidcState(this.auth, res, checks, { sso: conn.orgId });
    res.redirect(url);
  }

  @Public()
  @Get('auth/sso/callback')
  async ssoCallback(@Req() req: Request, @Res() res: Response) {
    const state = await takeOidcState(this.auth, req, res);
    const conn = state.sso && !state.link ? await this.sso.forOrg(state.sso) : null;
    if (!conn) throw new ForbiddenException('SSO flow expired');
    await this.gate.assert(conn.orgId, 'sso');
    const info = await finishOidc(this.oidc, this.log, req, state, conn.client);
    if (!info.email || !info.emailVerified || !(await this.sso.domainVerified(conn.orgId, info.email))) {
      throw new ForbiddenException('The identity provider did not vouch for an e-mail of a verified domain');
    }
    let user = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (!user) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: normalizeEmail(info.email) } });
      if (byEmail && !implicitLinkAllowed(byEmail) && !(await this.sso.mayLinkExisting(conn.orgId, byEmail.id, info.email))) {
        throw new ForbiddenException('An account already exists for this e-mail: log in with your password, then link your SSO identity in your profile');
      }
      user = byEmail
        ? await this.prisma.user.update({ where: { id: byEmail.id }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject, emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date() } })
        : await this.prisma.user.create({ data: { email: normalizeEmail(info.email), name: info.name, oidcIssuer: info.issuer, oidcSubject: info.subject, emailVerifiedAt: new Date() } });
    }
    // Just-in-time membership; an existing role (e.g. owner) is never downgraded. A new member takes a paid seat (Enterprise).
    const uid = user.id;
    const isMember = async (tx: Tx) => !!(await tx.membership.findUnique({ where: { userId_organizationId: { userId: uid, organizationId: conn.orgId } }, select: { userId: true } }));
    await this.entitlements.withSeat(conn.orgId, { alreadyMember: isMember }, async (tx) => {
      await tx.membership.upsert({
        where: { userId_organizationId: { userId: uid, organizationId: conn.orgId } },
        create: { userId: uid, organizationId: conn.orgId, role: 'member' }, update: {},
      });
    });
    await this.audit.log(conn.orgId, `user:${user.id}`, 'sso.login', user.id);
    await finishOidcLogin(this.auth, this.prisma, res, user, conn.orgId);
  }
}
