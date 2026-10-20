import { ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import type { Request, Response } from 'express';
import { Secret, TOTP } from 'otpauth';
import { config, secureCookies } from '../config.js';
import { AuditService } from '../core/audit.service.js';
import { decrypt, encrypt, randomToken, sha256 } from '../core/crypto.js';
import { PrismaService } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { Principal } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';

export const SESSION_COOKIE = 'st_session';
export const CSRF_COOKIE = 'st_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const SESSION_DAYS = 7;
const LOGIN_WINDOW_S = 900;

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

@Injectable()
export class AuthService {
  private readonly attempts = new RateLimiter();
  private dummyHash?: Promise<string>;
  private readonly keyUsed = new Map<string, number>();

  constructor(private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly audit: AuditService) {}

  hashPassword(password: string) {
    return argon2.hash(password, { type: argon2.argon2id });
  }

  /** Single mode: only the very first user may sign up. Multi mode: SIGNUP_ENABLED. */
  async signupAllowed(): Promise<boolean> {
    if (config.tenancyMode === 'multi') return config.signupEnabled;
    return (await this.prisma.user.count()) === 0;
  }

  async signup(input: { email: string; password?: string; name?: string; organizationName?: string; oidc?: { issuer: string; subject: string } }) {
    const email = normalizeEmail(input.email);
    const passwordHash = input.password ? await this.hashPassword(input.password) : null;
    const { user, org } = await this.prisma.$transaction(async (tx) => {
      // Serializes concurrent sign-ups so "first user" in single mode is decided once.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sheeptrack.signup'))`;
      const allowed = config.tenancyMode === 'multi' ? config.signupEnabled : (await tx.user.count()) === 0;
      if (!allowed) throw new ForbiddenException('Sign-up is closed');
      if (await tx.user.findUnique({ where: { email } })) throw new HttpException('Email already registered', HttpStatus.CONFLICT);
      const user = await tx.user.create({ data: { email, name: input.name, passwordHash, oidcIssuer: input.oidc?.issuer, oidcSubject: input.oidc?.subject } });
      const org = await tx.organization.create({ data: { name: input.organizationName ?? `${input.name ?? email}'s organization` } });
      await tx.membership.create({ data: { userId: user.id, organizationId: org.id, role: 'owner' } });
      return { user, org };
    });
    await this.audit.log(org.id, `user:${user.id}`, 'organization.create', org.id, { via: 'signup' });
    return { user, orgId: org.id };
  }

  /** Login with per-IP and per-email throttling (SEC-09); constant work for unknown e-mails. */
  async login(emailRaw: string, password: string, totpCode: string | undefined, ip: string) {
    const email = normalizeEmail(emailRaw);
    const wait = Math.max(this.attempts.take(`ip:${ip}`, 30 / LOGIN_WINDOW_S, 30), this.attempts.take(`email:${email}`, 10 / LOGIN_WINDOW_S, 10));
    if (wait) throw new TooManyRequestsException(wait, 'Too many login attempts');
    const user = await this.prisma.user.findUnique({ where: { email } });
    this.dummyHash ??= this.hashPassword(randomToken());
    const ok = await argon2.verify(user?.passwordHash ?? (await this.dummyHash), password).catch(() => false);
    if (!user || !user.passwordHash || !ok) throw new UnauthorizedException('Invalid credentials');
    if (user.totpEnabled) {
      if (!totpCode) throw new UnauthorizedException({ statusCode: 401, message: 'TOTP code required', totpRequired: true });
      if (!this.checkTotp(user.email, user.totpSecret!, totpCode)) throw new UnauthorizedException('Invalid TOTP code');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return user;
  }

  /** Default organization for a fresh session: the oldest membership. */
  async defaultOrg(userId: string): Promise<string | undefined> {
    const m = await this.prisma.membership.findFirst({ where: { userId }, orderBy: { createdAt: 'asc' } });
    return m?.organizationId;
  }

  async issueSession(res: Response, userId: string, orgId?: string) {
    const token = await this.jwt.signAsync({ sub: userId, org: orgId }, { expiresIn: `${SESSION_DAYS}d` });
    const opts = { sameSite: 'lax' as const, secure: secureCookies, path: '/', maxAge: SESSION_DAYS * 86_400_000 };
    res.cookie(SESSION_COOKIE, token, { ...opts, httpOnly: true });
    res.cookie(CSRF_COOKIE, randomToken(24), { ...opts, httpOnly: false }); // double-submit: the SPA echoes it in X-CSRF-Token
  }

  clearSession(res: Response) {
    res.clearCookie(SESSION_COOKIE, { path: '/' });
    res.clearCookie(CSRF_COOKIE, { path: '/' });
  }

  csrfOk(req: Request): boolean {
    const cookie = req.cookies?.[CSRF_COOKIE];
    return typeof cookie === 'string' && cookie.length > 0 && req.headers[CSRF_HEADER] === cookie;
  }

  /** Session cookie, or `Authorization: Bearer sk_…` private API key. */
  async authenticate(req: Request): Promise<Principal | null> {
    const h = req.headers.authorization;
    if (h?.startsWith('Bearer ')) {
      const secret = h.slice(7).trim();
      if (!secret.startsWith('sk_')) return null;
      const key = await this.prisma.apiKey.findUnique({ where: { keyHash: sha256(secret) } });
      if (!key || key.revokedAt) return null;
      this.touchKey(key.id);
      return { kind: 'api_key', id: key.id, orgId: key.organizationId, projectId: key.projectId, scopes: key.scopes };
    }
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return null;
    try {
      const p = await this.jwt.verifyAsync<{ sub: string; org?: string }>(token);
      return { kind: 'user', id: p.sub, orgId: p.org };
    } catch {
      return null;
    }
  }

  /** last_used_at, written at most once a minute per key. */
  private touchKey(id: string) {
    const now = Date.now();
    if (now - (this.keyUsed.get(id) ?? 0) < 60_000) return;
    this.keyUsed.set(id, now);
    this.prisma.apiKey.update({ where: { id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }

  async me(userId: string, currentOrgId?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { memberships: { include: { organization: true }, orderBy: { createdAt: 'asc' } } } });
    if (!user) throw new NotFoundException();
    const organizations = user.memberships.map((m) => ({ id: m.organizationId, name: m.organization.name, role: m.role }));
    return {
      user: { id: user.id, email: user.email, name: user.name, totpEnabled: user.totpEnabled },
      organizations,
      currentOrganizationId: organizations.some((o) => o.id === currentOrgId) ? currentOrgId : organizations[0]?.id ?? null,
      tenancyMode: config.tenancyMode,
    };
  }

  // ---- TOTP (FR-PRJ-05) ----
  private totp(email: string, base32: string) {
    return new TOTP({ issuer: 'SheepTrack', label: email, secret: Secret.fromBase32(base32), algorithm: 'SHA1', digits: 6, period: 30 });
  }

  private checkTotp(email: string, encSecret: string, code: string) {
    return this.totp(email, decrypt(encSecret)).validate({ token: code.replace(/\s/g, ''), window: 1 }) !== null;
  }

  async totpEnroll(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabled) throw new HttpException('TOTP already enabled', HttpStatus.CONFLICT);
    const secret = new Secret({ size: 20 }).base32;
    await this.prisma.user.update({ where: { id: userId }, data: { totpSecret: encrypt(secret) } });
    return { secret, otpauthUrl: this.totp(user.email, secret).toString() };
  }

  async totpVerify(userId: string, code: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.totpSecret) throw new ForbiddenException('Call /auth/totp/enroll first');
    if (!this.checkTotp(user.email, user.totpSecret, code)) throw new UnauthorizedException('Invalid TOTP code');
    await this.prisma.user.update({ where: { id: userId }, data: { totpEnabled: true } });
    return { totpEnabled: true };
  }
}
