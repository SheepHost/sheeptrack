import { Body, Controller, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Post, Query, Req, Res } from '@nestjs/common';
import { EntitlementsService } from '../billing/entitlements.service.js';
import { ipBucket } from '../ingest/guard.lib.js';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { config, secureCookies } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { AuthService, normalizeEmail } from './auth.service.js';
import { NoTenant, Public, Tenant } from './decorators.js';
import { DeleteAccountDto, EmailDto, LoginDto, ResetPasswordDto, SignupDto, SwitchOrgDto, TotpCodeDto, VerifyEmailDto } from './dto.js';
import { OIDC_COOKIE, OIDC_TOTP_COOKIE, OidcService, canAutoLink, implicitLinkAllowed, ssoRedirectUri, type OidcChecks, type OidcClientConfig } from './oidc.service.js';
import { SsoService } from './sso.service.js';
import type { User } from '../generated/prisma/client.js';

const FLOW_PATH = '/api/v1/auth';
const TOTP_PATH = '/api/v1/auth/oidc';
const flowCookie = { httpOnly: true, sameSite: 'lax' as const, secure: secureCookies };

interface OidcState extends OidcChecks { sso?: string; link?: string }

@ApiTags('auth')
@Controller('api/v1')
export class AuthController {
  private readonly log = new Logger('OIDC');

  constructor(
    private readonly auth: AuthService, private readonly oidc: OidcService, private readonly sso: SsoService,
    private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly entitlements: EntitlementsService,
  ) {}

  @Public()
  @Get('auth/config')
  async authConfig() {
    return { signupAllowed: await this.auth.signupAllowed(), oidcEnabled: !!config.oidc, tenancyMode: config.tenancyMode, emailVerificationRequired: config.requireEmailVerification, playerOrigin: config.playerOrigin ?? null };
  }

  /** Multi mode with verification: no session at sign-up. The e-mail link only confirms the address; the user signs in afterwards (201 status kept for the SPA). */
  @Public()
  @Post('auth/signup')
  async signup(@Body() dto: SignupDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.auth.checkSignupAbuse(dto.email, req.ip ?? '');
    const created = await this.auth.signup(dto);
    // Existing address: same answer as a sign-up awaiting its e-mail link (an oracle remains only on instances without e-mail verification).
    if (!created) return { verificationRequired: true, email: normalizeEmail(dto.email) };
    const { user, orgId } = created;
    if (!user.emailVerifiedAt && config.requireEmailVerification) return { verificationRequired: true, email: user.email };
    await this.auth.issueSession(res, user.id, orgId);
    return this.auth.me(user.id, orgId);
  }

  @Public()
  @Post('auth/verify-email')
  @HttpCode(200)
  async verifyEmail(@Body() dto: VerifyEmailDto) {
    await this.auth.verifyEmail(dto.token);
    return { verified: true }; // no session: the link proves the address, signing in stays a separate step
  }

  @Public()
  @Post('auth/resend-verification')
  @HttpCode(204)
  async resend(@Body() dto: EmailDto, @Req() req: Request) {
    await this.auth.resendVerification(dto.email, req.ip ?? '', req.cookies);
  }

  @Public()
  @Post('auth/forgot-password')
  @HttpCode(204)
  async forgotPassword(@Body() dto: EmailDto, @Req() req: Request) {
    await this.auth.requestPasswordReset(dto.email, req.ip ?? '', req.cookies);
  }

  /** No session is opened: the user logs in with the new password (and TOTP when enabled). */
  @Public()
  @Post('auth/reset-password')
  @HttpCode(204)
  async resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.auth.resetPassword(dto.token, dto.password, req.ip ?? '');
    // The owner proved the address: this browser is known from now on (no session is opened). Not with TOTP: the cookie only follows a full login.
    if (!user.totpEnabled) this.auth.issueDeviceCookie(res, user);
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.auth.login(dto.email, dto.password, dto.totp, req.ip ?? '', req.cookies);
    const orgId = await this.auth.defaultOrg(user.id);
    await this.auth.issueSession(res, user.id, orgId);
    this.auth.issueDeviceCookie(res, user);
    return this.auth.me(user.id, orgId);
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    // Revokes the user's sessions everywhere (stolen cookie included); CSRF-checked so a third-party page cannot do it, never for a support session.
    const p = await this.auth.authenticate(req);
    if (p?.kind === 'user' && !p.support && this.auth.csrfOk(req)) await this.auth.revokeSessions(p.id);
    this.auth.clearSession(res);
  }

  @NoTenant()
  @Post('auth/totp/enroll')
  totpEnroll(@Tenant() t: TenantStore) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    return this.auth.totpEnroll(t.principal!.id);
  }

  @NoTenant()
  @Post('auth/totp/verify')
  @HttpCode(200)
  async totpVerify(@Tenant() t: TenantStore, @Body() dto: TotpCodeDto, @Res({ passthrough: true }) res: Response) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    const out = await this.auth.totpVerify(t.principal!.id, dto.code);
    await this.auth.issueSession(res, t.principal!.id, t.principal!.orgId); // other sessions were revoked
    return out;
  }

  /** Replaces the backup codes; no session change. */
  @NoTenant()
  @Post('auth/totp/backup-codes')
  @HttpCode(200)
  totpBackupCodes(@Tenant() t: TenantStore, @Body() dto: TotpCodeDto) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    return this.auth.totpRegenerateBackupCodes(t.principal!.id, dto.code);
  }

  @NoTenant()
  @Post('auth/totp/disable')
  @HttpCode(200)
  async totpDisable(@Tenant() t: TenantStore, @Body() dto: TotpCodeDto, @Res({ passthrough: true }) res: Response) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    const out = await this.auth.totpDisable(t.principal!.id, dto.code);
    await this.auth.issueSession(res, t.principal!.id, t.principal!.orgId); // other sessions were revoked
    return out;
  }

  /** Under /auth/ so that a refused password or code answers 401 without signing the dashboard out. */
  @NoTenant()
  @Post('auth/delete-account')
  @HttpCode(204)
  async deleteAccount(@Tenant() t: TenantStore, @Body() dto: DeleteAccountDto, @Res({ passthrough: true }) res: Response) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    await this.auth.deleteAccount(t.principal!.id, dto);
    this.auth.clearSession(res);
  }

  // ---- OIDC: instance-wide provider (FR-PRJ-06) ----
  @Public()
  @Get('auth/oidc/login')
  async oidcLogin(@Res() res: Response) {
    const { url, checks } = await this.oidc.start();
    await this.setState(res, checks, {});
    res.redirect(url);
  }

  /** Explicit link of the OIDC identity to the signed-in account (session + CSRF checked by the guard). */
  @NoTenant()
  @Post('me/oidc/link')
  @HttpCode(200)
  async oidcLinkStart(@Tenant() t: TenantStore, @Res({ passthrough: true }) res: Response) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    const { url, checks } = await this.oidc.start();
    await this.setState(res, checks, { link: t.principal!.id });
    return { url };
  }

  @Public()
  @Get('auth/oidc/callback')
  async oidcCallback(@Req() req: Request, @Res() res: Response) {
    const state = await this.takeState(req, res);
    if (state.sso) throw new ForbiddenException('OIDC flow expired');
    const info = await this.finish(req, state);

    if (state.link) return this.completeLink(req, res, state.link, info);
    if (info.email) await this.auth.assertNoSsoEnforced(normalizeEmail(info.email)); // before any JIT sign-up

    let user = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (!user && info.email) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: normalizeEmail(info.email) } });
      if (byEmail) {
        // Never auto-link an account that holds a password or TOTP: the owner links explicitly from a signed-in session.
        if (!implicitLinkAllowed(byEmail) || !canAutoLink(info, config.oidc?.issuer)) {
          throw new ForbiddenException('An account already exists for this e-mail: log in with your password, then link your SSO identity in your profile');
        }
        user = await this.prisma.user.update({ where: { id: byEmail.id }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject, emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date() } });
      }
    }
    let orgId: string | undefined;
    if (!user) {
      if (!info.email || !info.emailVerified || !(await this.auth.signupAllowed())) throw new ForbiddenException('No account for this identity; ask for an invitation');
      const created = await this.auth.signup({ email: info.email, name: info.name, oidc: { issuer: info.issuer, subject: info.subject } });
      if (!created) throw new ForbiddenException('An account already exists for this e-mail: log in with your password, then link your SSO identity in your profile');
      ({ user, orgId } = created);
    }
    await this.auth.assertNoSsoEnforced(user.email); // the instance IdP is not the organization's SSO
    await this.finishLogin(res, user, orgId ?? (await this.auth.defaultOrg(user.id)));
  }

  /** Second factor of an OIDC login for accounts with TOTP enabled. */
  @Public()
  @Post('auth/oidc/totp')
  @HttpCode(200)
  async oidcTotp(@Req() req: Request, @Body() dto: TotpCodeDto, @Res({ passthrough: true }) res: Response) {
    const p = await this.auth.readToken<{ org?: string }>('oidc-totp', req.cookies?.[OIDC_TOTP_COOKIE]);
    if (!p?.sub) throw new ForbiddenException('OIDC login expired');
    this.auth.throttleTotp(p.sub);
    const user = await this.prisma.user.findUnique({ where: { id: p.sub } });
    if (!user?.totpEnabled || !(await this.auth.useSecondFactor(user, dto.code))) throw new ForbiddenException('Invalid TOTP code');
    res.clearCookie(OIDC_TOTP_COOKIE, { path: TOTP_PATH });
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.auth.issueSession(res, user.id, p.org);
    this.auth.issueDeviceCookie(res, user);
    return this.auth.me(user.id, p.org);
  }

  // ---- OIDC: per-organization SSO (FR-ORG-09) ----
  @Public()
  @Get('auth/sso/login')
  async ssoLogin(@Query('email') email: string | undefined, @Req() req: Request, @Res() res: Response) {
    this.auth.throttle(`sso:${ipBucket(req.ip)}`, 10 / 60, 10);
    const conn = typeof email === 'string' && email.length <= 254 ? await this.sso.forEmail(email) : null;
    if (!conn) throw new NotFoundException('No SSO for this address');
    const { url, checks } = await this.oidc.start(conn.client, ssoRedirectUri());
    await this.setState(res, checks, { sso: conn.orgId });
    res.redirect(url);
  }

  @Public()
  @Get('auth/sso/callback')
  async ssoCallback(@Req() req: Request, @Res() res: Response) {
    const state = await this.takeState(req, res);
    const conn = state.sso && !state.link ? await this.sso.forOrg(state.sso) : null;
    if (!conn) throw new ForbiddenException('SSO flow expired');
    const info = await this.finish(req, state, conn.client);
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
    await this.finishLogin(res, user, conn.orgId);
  }

  @NoTenant()
  @Get('me')
  me(@Tenant() t: TenantStore) {
    return this.auth.me(t.principal!.id, t.principal!.orgId, t.principal!.support);
  }

  @NoTenant()
  @Post('me/switch-org')
  @HttpCode(200)
  async switchOrg(@Tenant() t: TenantStore, @Body() dto: SwitchOrgDto, @Res({ passthrough: true }) res: Response) {
    const p = t.principal!;
    if (p.kind !== 'user') throw new ForbiddenException('Sessions only');
    this.noSupport(t); // a support session stays inside the organization that granted it
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: dto.organizationId } } });
    if (!m) throw new NotFoundException();
    await this.auth.issueSession(res, p.id, dto.organizationId);
    return this.auth.me(p.id, dto.organizationId);
  }

  // ---- helpers ----
  private noSupport(t: TenantStore) {
    if (t.principal?.support) throw new ForbiddenException('Not available during a support session');
  }

  private async setState(res: Response, checks: OidcChecks, extra: { sso?: string; link?: string }) {
    const signed = await this.auth.signToken('oidc-state', { ...checks, ...extra }, 600);
    res.cookie(OIDC_COOKIE, signed, { ...flowCookie, path: FLOW_PATH, maxAge: 600_000 });
  }

  /** Reads and clears the state cookie; only a token of type "oidc-state" is accepted (never a session). */
  private async takeState(req: Request, res: Response): Promise<OidcState> {
    const raw = req.cookies?.[OIDC_COOKIE];
    res.clearCookie(OIDC_COOKIE, { path: FLOW_PATH });
    const state = await this.auth.readToken<OidcState & Record<string, unknown>>('oidc-state', raw);
    if (!state) throw new ForbiddenException('OIDC flow expired');
    return state;
  }

  private finish(req: Request, checks: OidcChecks, client?: OidcClientConfig) {
    return this.oidc.finish(new URL(req.originalUrl, config.publicUrl), checks, client).catch((err) => {
      this.log.warn(`callback failed: ${(err as Error).message}`);
      throw new ForbiddenException('OIDC authentication failed');
    });
  }

  private async completeLink(req: Request, res: Response, userId: string, info: { issuer: string; subject: string }) {
    const p = await this.auth.authenticate(req);
    if (!p || p.kind !== 'user' || p.id !== userId || p.support) throw new ForbiddenException('Sign in again to link your identity');
    const taken = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (taken && taken.id !== userId) throw new ForbiddenException('This identity is already linked to another account');
    await this.prisma.user.update({ where: { id: userId }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject } });
    res.redirect('/');
  }

  /** TOTP accounts do not get a session straight from the IdP: a short-lived pending token waits for the code. */
  private async finishLogin(res: Response, user: User, orgId?: string) {
    if (user.totpEnabled) {
      const pending = await this.auth.signToken('oidc-totp', { sub: user.id, org: orgId }, 300);
      res.cookie(OIDC_TOTP_COOKIE, pending, { ...flowCookie, path: TOTP_PATH, maxAge: 300_000 });
      return res.redirect('/?totp=required');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.auth.issueSession(res, user.id, orgId);
    this.auth.issueDeviceCookie(res, user);
    res.redirect('/');
  }
}
