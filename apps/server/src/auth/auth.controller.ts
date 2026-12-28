import { Body, Controller, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { config } from '../config.js';
import { PrismaService } from '../core/prisma.service.js';
import { safePath } from '../core/safe-path.js';
import type { TenantStore } from '../core/tenant-context.js';
import { AuthService, normalizeEmail } from './auth.service.js';
import { NoTenant, Public, Tenant } from './decorators.js';
import { ChangePasswordDto, DeleteAccountDto, EmailDto, LanguageDto, LoginDto, ResetPasswordDto, SignupDto, SwitchOrgDto, TotpCodeDto, VerifyEmailDto } from './dto.js';
import { OIDC_TOTP_COOKIE, OidcService, canAutoLink, googleOwnsEmail, implicitLinkAllowed, isGoogleIssuer, type OidcChecks } from './oidc.service.js';
import { OidcRefusal, TOTP_PATH, finishOidc, finishOidcLogin, oidcStep, setOidcState, takeOidcState, type OidcExtra } from './oidc-flow.js';

@ApiTags('auth')
@Controller('api/v1')
export class AuthController {
  private readonly log = new Logger('OIDC');

  constructor(private readonly auth: AuthService, private readonly oidc: OidcService, private readonly prisma: PrismaService) {}

  @Public()
  @Get('auth/config')
  async authConfig() {
    return { signupAllowed: await this.auth.signupAllowed(), oidcEnabled: !!config.oidc, oidcProvider: this.provider() ?? null, orgSsoEnabled: await this.auth.orgSsoOffered(), tenancyMode: config.tenancyMode, emailVerificationRequired: config.requireEmailVerification, mailConfigured: this.auth.mailConfigured, playerOrigin: config.playerOrigin ?? null };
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

  /** Under /auth/ so that a refused password answers 401 without signing the dashboard out. */
  @NoTenant()
  @Post('auth/change-password')
  @HttpCode(204)
  async changePassword(@Tenant() t: TenantStore, @Body() dto: ChangePasswordDto, @Res({ passthrough: true }) res: Response) {
    this.noSupport(t);
    if (t.principal!.kind !== 'user') throw new ForbiddenException('Sessions only');
    const user = await this.auth.changePassword(t.principal!.id, dto.currentPassword, dto.password);
    await this.auth.issueSession(res, user.id, t.principal!.orgId); // other sessions were revoked
    this.auth.issueDeviceCookie(res, user); // the old cookie followed the old password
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
  async oidcLogin(@Query('redirect') redirect: string | undefined, @Res() res: Response) {
    await oidcStep(res, this.log, async (flow) => {
      Object.assign(flow, { redirect: safePath(redirect), provider: this.provider() });
      const { url, checks } = await this.oidc.start();
      await this.setState(res, checks, { redirect });
      res.redirect(url);
    });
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
    await oidcStep(res, this.log, async (flow) => {
      flow.provider = this.provider();
      const state = await this.takeState(req, res);
      if (state.sso) throw new OidcRefusal('expired', 'OIDC flow expired');
      Object.assign(flow, { link: state.link, redirect: state.redirect });
      const info = await this.finish(req, state);
      if (state.link) return this.completeLink(req, res, state.link, info);
      return this.completeLogin(res, info, state.redirect);
    });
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

  @NoTenant()
  @Get('me')
  me(@Tenant() t: TenantStore) {
    return this.auth.me(t.principal!.id, t.principal!.orgId, t.principal!.support);
  }

  /** The language of the e-mails this person receives (the dashboard sends its own language). Not changeable during a support session. */
  @NoTenant()
  @Put('me/language')
  @HttpCode(200)
  async setLanguage(@Tenant() t: TenantStore, @Body() dto: LanguageDto) {
    const p = t.principal!;
    if (p.kind !== 'user') throw new ForbiddenException('Sessions only');
    this.noSupport(t);
    await this.prisma.user.update({ where: { id: p.id }, data: { language: dto.language }, select: { id: true } });
    return { language: dto.language };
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

  private provider(): 'google' | undefined { return isGoogleIssuer(config.oidc?.issuer) ? 'google' : undefined; }

  private setState(res: Response, checks: OidcChecks, extra: OidcExtra) { return setOidcState(this.auth, res, checks, extra); }
  private takeState(req: Request, res: Response) { return takeOidcState(this.auth, req, res); }
  private finish(req: Request, checks: OidcChecks) { return finishOidc(this.oidc, this.log, req, checks); }

  private async completeLogin(res: Response, info: Awaited<ReturnType<OidcService['finish']>>, redirect?: string) {
    if (info.email) await this.auth.assertNoSsoEnforced(normalizeEmail(info.email)); // before any JIT sign-up

    let user = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (!user && info.email) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: normalizeEmail(info.email) } });
      if (byEmail) {
        // Never auto-link an account that holds a password or TOTP: the owner links explicitly from a signed-in session.
        if (!implicitLinkAllowed(byEmail) || !canAutoLink(info, config.oidc?.issuer)) throw new OidcRefusal('account_exists', 'An account already exists for this e-mail');
        if (isGoogleIssuer(info.issuer) && !googleOwnsEmail(info)) throw new OidcRefusal('account_exists', 'Google does not vouch for the current owner of this e-mail');
        user = await this.prisma.user.update({ where: { id: byEmail.id }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject, emailVerifiedAt: byEmail.emailVerifiedAt ?? new Date() } });
      }
    }
    let orgId: string | undefined;
    if (!user) {
      if (!(await this.auth.signupAllowed())) throw new OidcRefusal('no_account', 'No account for this identity');
      if (!info.email || !info.emailVerified) throw new OidcRefusal('email_unverified', 'The provider did not confirm an e-mail address');
      // Whoever holds this Google account may no longer own the mailbox. Nothing is created and no mail leaves: confirming one would hand the owner's click to the identity linked here.
      if (isGoogleIssuer(info.issuer) && !googleOwnsEmail(info)) throw new OidcRefusal('email_not_hosted', 'Google does not host this e-mail');
      const created = await this.auth.signup({ email: info.email, name: info.name, oidc: { issuer: info.issuer, subject: info.subject } });
      if (!created) throw new OidcRefusal('account_exists', 'An account already exists for this e-mail');
      ({ user, orgId } = created);
    }
    await this.auth.assertNoSsoEnforced(user.email); // the instance IdP is not the organization's SSO
    await finishOidcLogin(this.auth, this.prisma, res, user, orgId ?? (await this.auth.defaultOrg(user.id)), redirect);
  }

  private async completeLink(req: Request, res: Response, userId: string, info: { issuer: string; subject: string }) {
    const p = await this.auth.authenticate(req);
    if (!p || p.kind !== 'user' || p.id !== userId || p.support) throw new OidcRefusal('expired', 'Sign in again to link your identity');
    const taken = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (taken && taken.id !== userId) throw new OidcRefusal('already_linked', 'This identity is already linked to another account');
    await this.prisma.user.update({ where: { id: userId }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject } });
    res.redirect(`/account?sso=linked${this.provider() ? `&provider=${this.provider()}` : ''}`);
  }
}
