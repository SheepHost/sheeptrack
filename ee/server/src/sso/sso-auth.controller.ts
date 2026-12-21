import { Controller, Get, Logger, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { EntitlementsService, SeatsExhaustedException } from '@sheeptrack/server/billing/entitlements.service.js';
import { AuditService } from '@sheeptrack/server/core/audit.service.js';
import { PrismaService, type Tx } from '@sheeptrack/server/core/prisma.service.js';
import { safePath } from '@sheeptrack/server/core/safe-path.js';
import { ipBucket } from '@sheeptrack/server/ingest/guard.lib.js';
import { Public } from '@sheeptrack/server/auth/decorators.js';
import { AuthService, normalizeEmail } from '@sheeptrack/server/auth/auth.service.js';
import { OidcService, implicitLinkAllowed, ssoRedirectUri } from '@sheeptrack/server/auth/oidc.service.js';
import { OidcRefusal, finishOidc, finishOidcLogin, oidcStep, setOidcState, takeOidcState, type OidcRequest as Request, type OidcResponse as Response } from '@sheeptrack/server/auth/oidc-flow.js';
import { SsoService } from './sso.service.js';

/**
 * Sign-in through an organization's identity provider (FR-ORG-09), module `sso`. Both routes keep working when the organization
 * no longer has the module: enforcement stays on for it (see sso-enforcement.provider.ts), so its members must still be able to sign in.
 */
@ApiTags('auth')
@Controller('api/v1')
export class SsoAuthController {
  private readonly log = new Logger('OIDC');

  constructor(
    private readonly auth: AuthService, private readonly oidc: OidcService, private readonly sso: SsoService, private readonly prisma: PrismaService,
    private readonly audit: AuditService, private readonly entitlements: EntitlementsService,
  ) {}

  @Public()
  @Get('auth/sso/login')
  async ssoLogin(@Query('email') email: string | undefined, @Query('redirect') redirect: string | undefined, @Req() req: Request, @Res() res: Response) {
    await oidcStep(res, this.log, async (flow) => {
      flow.redirect = safePath(redirect);
      this.auth.throttle(`sso:${ipBucket(req.ip)}`, 10 / 60, 10);
      const conn = typeof email === 'string' && email.length <= 254 ? await this.sso.forEmail(email) : null;
      if (!conn) throw new OidcRefusal('no_org_sso', 'No SSO for this address');
      const { url, checks } = await this.oidc.start(conn.client, ssoRedirectUri());
      await setOidcState(this.auth, res, checks, { sso: conn.orgId, redirect });
      res.redirect(url);
    });
  }

  @Public()
  @Get('auth/sso/callback')
  async ssoCallback(@Req() req: Request, @Res() res: Response) {
    await oidcStep(res, this.log, async (flow) => {
      const state = await takeOidcState(this.auth, req, res);
      const conn = state.sso && !state.link ? await this.sso.forOrg(state.sso) : null;
      if (!conn) throw new OidcRefusal('expired', 'SSO flow expired');
      flow.redirect = state.redirect;
      await this.complete(res, conn, await finishOidc(this.oidc, this.log, req, state, conn.client), state.redirect);
    });
  }

  private async complete(res: Response, conn: NonNullable<Awaited<ReturnType<SsoService['forOrg']>>>, info: Awaited<ReturnType<OidcService['finish']>>, redirect?: string) {
    if (!info.email || !info.emailVerified || !(await this.sso.domainVerified(conn.orgId, info.email))) {
      throw new OidcRefusal('unverified_domain', 'The identity provider did not vouch for an e-mail of a verified domain');
    }
    let user = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (!user) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: normalizeEmail(info.email) } });
      if (byEmail && !implicitLinkAllowed(byEmail) && !(await this.sso.mayLinkExisting(conn.orgId, byEmail.id, info.email))) {
        throw new OidcRefusal('account_exists', 'An account already exists for this e-mail');
      }
      user = byEmail
        ? await this.prisma.user.update({ where: { id: byEmail.id }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject, emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date() } })
        : await this.prisma.user.create({ data: { email: normalizeEmail(info.email), name: info.name, oidcIssuer: info.issuer, oidcSubject: info.subject, emailVerifiedAt: new Date() } });
    }
    // Just-in-time membership; an existing role (e.g. owner) is never downgraded. A new member takes a paid seat (Enterprise).
    const uid = user.id;
    const isMember = async (tx: Tx) => !!(await tx.membership.findUnique({ where: { userId_organizationId: { userId: uid, organizationId: conn.orgId } }, select: { userId: true } }));
    try {
      await this.entitlements.withSeat(conn.orgId, { alreadyMember: isMember }, async (tx) => {
        await tx.membership.upsert({
          where: { userId_organizationId: { userId: uid, organizationId: conn.orgId } },
          create: { userId: uid, organizationId: conn.orgId, role: 'member' }, update: {},
        });
      });
    } catch (e) {
      if (e instanceof SeatsExhaustedException) throw new OidcRefusal('seats_exhausted', e.message); // no session, no membership, nothing recorded
      throw e;
    }
    await this.audit.log(conn.orgId, `user:${user.id}`, 'sso.login', user.id);
    await finishOidcLogin(this.auth, this.prisma, res, user, conn.orgId, redirect);
  }
}
