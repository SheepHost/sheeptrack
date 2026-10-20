import { Body, Controller, ForbiddenException, Get, HttpCode, Logger, NotFoundException, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { JwtService } from '@nestjs/jwt';
import type { Request, Response } from 'express';
import { config, secureCookies } from '../config.js';
import { PrismaService } from '../core/prisma.service.js';
import type { TenantStore } from '../core/tenant-context.js';
import { AuthService, normalizeEmail } from './auth.service.js';
import { NoTenant, Public, Tenant } from './decorators.js';
import { LoginDto, SignupDto, SwitchOrgDto, TotpCodeDto } from './dto.js';
import { OIDC_COOKIE, OidcService, canAutoLink } from './oidc.service.js';

@ApiTags('auth')
@Controller('api/v1')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly oidc: OidcService, private readonly prisma: PrismaService, private readonly jwt: JwtService) {}

  @Public()
  @Get('auth/config')
  async authConfig() {
    return { signupAllowed: await this.auth.signupAllowed(), oidcEnabled: !!config.oidc, tenancyMode: config.tenancyMode };
  }

  @Public()
  @Post('auth/signup')
  async signup(@Body() dto: SignupDto, @Res({ passthrough: true }) res: Response) {
    const { user, orgId } = await this.auth.signup(dto);
    await this.auth.issueSession(res, user.id, orgId);
    return this.auth.me(user.id, orgId);
  }

  @Public()
  @Post('auth/login')
  @HttpCode(200)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = await this.auth.login(dto.email, dto.password, dto.totp, req.ip ?? '');
    const orgId = await this.auth.defaultOrg(user.id);
    await this.auth.issueSession(res, user.id, orgId);
    return this.auth.me(user.id, orgId);
  }

  @Public()
  @Post('auth/logout')
  @HttpCode(204)
  logout(@Res({ passthrough: true }) res: Response) {
    this.auth.clearSession(res);
  }

  @NoTenant()
  @Post('auth/totp/enroll')
  totpEnroll(@Tenant() t: TenantStore) {
    return this.auth.totpEnroll(t.principal!.id);
  }

  @NoTenant()
  @Post('auth/totp/verify')
  @HttpCode(200)
  totpVerify(@Tenant() t: TenantStore, @Body() dto: TotpCodeDto) {
    return this.auth.totpVerify(t.principal!.id, dto.code);
  }

  @Public()
  @Get('auth/oidc/login')
  async oidcLogin(@Res() res: Response) {
    const { url, checks } = await this.oidc.start();
    const signed = await this.jwt.signAsync(checks, { expiresIn: '10m' });
    res.cookie(OIDC_COOKIE, signed, { httpOnly: true, sameSite: 'lax', secure: secureCookies, path: '/api/v1/auth/oidc', maxAge: 600_000 });
    res.redirect(url);
  }

  @Public()
  @Get('auth/oidc/callback')
  async oidcCallback(@Req() req: Request, @Res() res: Response) {
    const raw = req.cookies?.[OIDC_COOKIE];
    if (!raw) throw new ForbiddenException('OIDC flow expired');
    res.clearCookie(OIDC_COOKIE, { path: '/api/v1/auth/oidc' });
    const checks = await this.jwt.verifyAsync<{ verifier: string; state: string; nonce: string }>(raw).catch(() => null);
    if (!checks) throw new ForbiddenException('OIDC flow expired');
    const info = await this.oidc.finish(new URL(req.originalUrl, config.publicUrl), checks).catch((err) => {
      new Logger('OIDC').warn(`callback failed: ${(err as Error).message}`);
      throw new ForbiddenException('OIDC authentication failed');
    });

    let user = await this.prisma.user.findUnique({ where: { oidcIssuer_oidcSubject: { oidcIssuer: info.issuer, oidcSubject: info.subject } } });
    if (!user && info.email) {
      const byEmail = await this.prisma.user.findUnique({ where: { email: normalizeEmail(info.email) } });
      if (byEmail) {
        if (!canAutoLink(info, config.oidc?.issuer)) throw new ForbiddenException('An account already exists for this e-mail: log in with your password');
        user = await this.prisma.user.update({ where: { id: byEmail.id }, data: { oidcIssuer: info.issuer, oidcSubject: info.subject } });
      }
    }
    let orgId: string | undefined;
    if (!user) {
      if (!info.email || !info.emailVerified || !(await this.auth.signupAllowed())) throw new ForbiddenException('No account for this identity; ask for an invitation');
      ({ user, orgId } = await this.auth.signup({ email: info.email, name: info.name, oidc: { issuer: info.issuer, subject: info.subject } }));
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await this.auth.issueSession(res, user.id, orgId ?? (await this.auth.defaultOrg(user.id)));
    res.redirect('/');
  }

  @NoTenant()
  @Get('me')
  me(@Tenant() t: TenantStore) {
    return this.auth.me(t.principal!.id, t.principal!.orgId);
  }

  @NoTenant()
  @Post('me/switch-org')
  @HttpCode(200)
  async switchOrg(@Tenant() t: TenantStore, @Body() dto: SwitchOrgDto, @Res({ passthrough: true }) res: Response) {
    const p = t.principal!;
    if (p.kind !== 'user') throw new ForbiddenException('Sessions only');
    const m = await this.prisma.membership.findUnique({ where: { userId_organizationId: { userId: p.id, organizationId: dto.organizationId } } });
    if (!m) throw new NotFoundException();
    await this.auth.issueSession(res, p.id, dto.organizationId);
    return this.auth.me(p.id, dto.organizationId);
  }
}
