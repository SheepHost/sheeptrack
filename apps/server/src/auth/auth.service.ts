import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable, Logger, NotFoundException, Optional, UnauthorizedException } from '@nestjs/common';
import { ipBucket } from '../ingest/guard.lib.js';
import type { BeforeApplicationShutdown } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import argon2 from 'argon2';
import { hashPassword } from '../core/password.js';
import type { Request, Response } from 'express';
import { Secret, TOTP } from 'otpauth';
import { config, secureCookies } from '../config.js';
import { defaultPlanId } from '../core/usage.service.js';
import { MailerService } from '../core/mailer.service.js';
import { isDisposable } from './disposable.js';
import { AuditService } from '../core/audit.service.js';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { decrypt, encrypt, randomToken, sha256 } from '../core/crypto.js';
import { PrismaService, type Tx } from '../core/prisma.service.js';
import { RateLimiter } from '../core/rate-limiter.js';
import type { Principal } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';
import { isGoogleIssuer } from './oidc.service.js';
import { SSO_ENFORCEMENT, type SsoEnforcement } from './sso-enforcement.js';
import { mailLocale } from '../billing/mail-text.js';
import { existingAccountMail, passwordResetMail, verificationMail, type Mail } from './account-mail.js';
import { renewing } from '../billing/billing.service.js';
import { dropMembership, lockOwners } from '../orgs/membership.js';

export const SESSION_COOKIE = 'st_session';
export const CSRF_COOKIE = 'st_csrf';
export const CSRF_HEADER = 'x-csrf-token';
const SESSION_DAYS = 7;
const LOGIN_WINDOW_S = 900;
/** Failed logins one account absorbs per window, from any client: past it, only clients holding a valid device cookie may still try. */
const LOGIN_FAILS_PER_ACCOUNT = 50;
/** Device cookie (OWASP "device cookies"): set after a successful login, signed, one per account, valid 90 days. */
export const DEVICE_COOKIE_PREFIX = 'st_dev_';
export const DEVICE_COOKIE_PATH = '/api/v1/auth';
const DEVICE_DAYS = 90;
/** Failed logins one device cookie absorbs per window before it stops counting as known. */
const DEVICE_FAILS = 10;
/** The fields of a user row a device cookie depends on. */
type DeviceUser = { id: string; passwordHash: string | null; totpEnabled?: boolean | null; totpSecret?: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VERIFY_HOURS = 48;
/** Public mail endpoints (reset, verification resend), per hour: per client, per client and address, and per address in total. */
const MAIL_REQ_PER_IP = 5;
const MAIL_REQ_PER_CLIENT_ACCOUNT = 3;
const MAIL_CAP_PER_ACCOUNT = 5;
const RESET_MINUTES = 60;
/** Detached tasks kept at once, and how long shutdown waits for them. */
const MAX_DETACHED = 1000;
const DRAIN_TIMEOUT_MS = 8000;
/** The JWT secret signs several kinds of tokens: `typ` keeps them from being replayed as one another. */
export type TokenType = 'session' | 'oidc-state' | 'oidc-totp';

export const normalizeEmail = (e: string) => e.trim().toLowerCase();

/** Name of the first organization when none was typed: the person's name, else the part of the address before the @. No sentence, so no language. */
export const defaultOrgName = (name: string | undefined, email: string) => (name?.trim() || email.slice(0, email.lastIndexOf('@'))).slice(0, 100);

/** Backup codes: 10 characters from an alphabet without look-alikes, shown as `xxxxx-xxxxx`. */
const BACKUP_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const BACKUP_CODE_COUNT = 10;
const BACKUP_SHAPE = /^[abcdefghjkmnpqrstuvwxyz2-9]{10}$/;
/** Spaces and dashes are ignored and case does not matter, so a code typed from a printout still matches. */
export const normalizeSecondFactor = (c: string) => c.replace(/[\s-]/g, '').toLowerCase();

export function generateBackupCodes(): { codes: string[]; hashes: string[] } {
  const raw = new Set<string>();
  while (raw.size < BACKUP_CODE_COUNT) raw.add(Array.from({ length: 10 }, () => BACKUP_ALPHABET[randomInt(BACKUP_ALPHABET.length)]).join(''));
  const list = [...raw];
  return { codes: list.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`), hashes: list.map(sha256) };
}

@Injectable()
export class AuthService implements BeforeApplicationShutdown {
  private readonly attempts = new RateLimiter();
  private readonly signups = new RateLimiter();
  private dummyHash?: Promise<string>;
  private readonly keyUsed = new Map<string, number>();
  private readonly log = new Logger('Auth');
  /** Detached work (mails of the "generic answer" endpoints) still running: see {@link detach} and {@link drain}. */
  private readonly detached = new Set<Promise<void>>();

  constructor(
    private readonly prisma: PrismaService, private readonly jwt: JwtService, private readonly audit: AuditService, private readonly mailer: MailerService,
    @Optional() @Inject(SSO_ENFORCEMENT) private readonly ssoEnforcement?: SsoEnforcement,
  ) {}

  hashPassword(password: string) {
    return hashPassword(password);
  }

  /** Single mode: only the very first user may sign up. Multi mode: SIGNUP_ENABLED. */
  async signupAllowed(): Promise<boolean> {
    if (config.tenancyMode === 'multi') return config.signupEnabled;
    return (await this.prisma.user.count()) === 0;
  }

  /** FR-ORG-11 anti-abuse for open sign-up (multi mode): per-IP throttle and throwaway domains refused. */
  checkSignupAbuse(email: string, ip: string) {
    if (config.tenancyMode !== 'multi') return;
    const wait = this.signups.take(`ip:${ipBucket(ip)}`, config.signupRatePerHour / 3600, config.signupRatePerHour);
    if (wait) throw new TooManyRequestsException(wait, 'Too many sign-ups');
    if (isDisposable(email)) throw new HttpException('Disposable e-mail addresses are not accepted', HttpStatus.BAD_REQUEST);
  }

  /** Without a mail transport the dashboard hands links over itself, or says that nothing can be sent. */
  get mailConfigured(): boolean {
    return this.mailer.configured;
  }

  private sendMail(to: string, mail: Mail) {
    return this.mailer.send(to, mail.subject, mail.text);
  }

  /** null when the address already has an account: its owner gets an e-mail, the caller answers as for a fresh sign-up (no account oracle). */
  async signup(input: { email: string; password?: string; name?: string; organizationName?: string; language?: 'fr' | 'en'; oidc?: { issuer: string; subject: string } }) {
    const email = normalizeEmail(input.email);
    if (!input.oidc) await this.assertNoSsoEnforced(email); // a password account under an enforced-SSO domain would sidestep the organization's IdP (the OIDC paths check it earlier)
    const passwordHash = input.password ? await this.hashPassword(input.password) : null;
    const created = await this.prisma.$transaction(async (tx) => {
      // Serializes concurrent sign-ups so "first user" in single mode is decided once.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sheeptrack.signup'))`;
      const allowed = config.tenancyMode === 'multi' ? config.signupEnabled : (await tx.user.count()) === 0;
      if (!allowed) throw new ForbiddenException('Sign-up is closed');
      if (await tx.user.findUnique({ where: { email } })) return null;
      // Verified at once for OIDC (IdP vouches) and single mode (closed instance); open sign-up proves the address by e-mail.
      const emailVerifiedAt = input.oidc || config.tenancyMode === 'single' ? new Date() : null;
      const user = await tx.user.create({ data: { email, name: input.name, language: input.language, passwordHash, emailVerifiedAt, oidcIssuer: input.oidc?.issuer, oidcSubject: input.oidc?.subject } });
      const org = await tx.organization.create({ data: { name: input.organizationName ?? defaultOrgName(input.name, email), planId: await defaultPlanId(tx) } });
      await tx.membership.create({ data: { userId: user.id, organizationId: org.id, role: 'owner' } });
      return { user, org };
    });
    if (!created) {
      if (this.signups.take(`dup:${email}`, 3 / 3600, 3)) return null; // no mail bombing of an address, silently
      const owner = await this.prisma.user.findUnique({ where: { email }, select: { language: true } }); // their language, not that of the page someone else may have typed the address on
      await this.sendMail(email, existingAccountMail(mailLocale(owner?.language), `${config.publicUrl}/login`));
      return null;
    }
    const { user, org } = created;
    await this.audit.log(org.id, `user:${user.id}`, 'organization.create', org.id, { via: 'signup' });
    if (!user.emailVerifiedAt && config.requireEmailVerification) await this.sendVerification(user);
    return { user, orgId: org.id };
  }

  /** Single-use token, stored hashed; older pending tokens of the user are invalidated. */
  async sendVerification({ id: userId, email, language }: { id: string; email: string; language: string | null }) {
    const token = randomToken();
    await this.prisma.$transaction([
      this.prisma.emailVerification.deleteMany({ where: { userId, usedAt: null } }),
      this.prisma.emailVerification.create({ data: { userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + VERIFY_HOURS * 3_600_000) } }),
    ]);
    await this.sendMail(email, verificationMail(mailLocale(language), `${config.publicUrl}/verify-email?token=${token}`, VERIFY_HOURS));
  }

  /**
   * Runs `work` after the response: the caller does not wait for it, so the answer time cannot tell an existing address (database
   * writes + SMTP) from an unknown one. A failure is logged, never thrown. At most {@link MAX_DETACHED} tasks wait at once (a hung SMTP
   * server must not pile them up without bound): beyond that the task is dropped and logged.
   */
  private detach(what: string, work: () => Promise<void>) {
    if (this.detached.size >= MAX_DETACHED) { this.log.error(`${what}: dropped, ${MAX_DETACHED} detached tasks already pending`); return; }
    const p: Promise<void> = Promise.resolve().then(work).catch((e: Error) => { this.log.error(`${what}: ${e.message}`); }).finally(() => { this.detached.delete(p); });
    this.detached.add(p);
  }

  /** Resolves once every detached task has finished (tests), or after `timeoutMs` (shutdown must not hang on a stuck SMTP server): the tasks still pending then are logged as lost. */
  async drain(timeoutMs = DRAIN_TIMEOUT_MS) {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), timeoutMs); timer.unref?.(); });
    try {
      const done = (async () => { while (this.detached.size) await Promise.allSettled([...this.detached]); return 'done' as const; })();
      if ((await Promise.race([done, timedOut])) === 'timeout' && this.detached.size) {
        this.log.error(`${this.detached.size} detached task(s) (mails) still pending after ${timeoutMs} ms, lost`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** A pending reset or verification mail is not lost on a restart. */
  async beforeApplicationShutdown() {
    await this.drain();
  }

  /** Generic answer whatever the address: no account oracle, and no work before the answer (see {@link detach}). */
  async resendVerification(emailRaw: string, ip: string, cookies?: Record<string, unknown>) {
    const email = normalizeEmail(emailRaw);
    this.throttleMailRequest('resend', email, ip);
    this.detach('verification mail not sent', async () => {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) { this.mailCapReached('resend', email); return; }
      if (!this.isKnownDevice(user, cookies?.[this.deviceCookieName(user.id)]) && this.mailCapReached('resend', email)) return; // a known browser of the owner is not held by the ceiling
      if (!user.emailVerifiedAt) await this.sendVerification(user);
    });
  }

  async verifyEmail(token: string) {
    const row = await this.prisma.emailVerification.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw new NotFoundException('Verification link invalid or expired');
    // An address whose domain was put under enforced SSO after the account was created has no password account to confirm.
    const owner = await this.prisma.user.findUnique({ where: { id: row.userId }, select: { email: true, emailVerifiedAt: true, oidcIssuer: true } });
    if (owner) await this.assertNoSsoEnforced(owner.email);
    const { count } = await this.prisma.emailVerification.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: new Date() } }); // atomic single use
    if (!count) throw new NotFoundException('Verification link invalid or expired');
    // Confirms the address only: the caller opens no session. An identity linked while the address was unproven may belong to someone else:
    // it is dropped, along with the sessions it may have opened.
    return this.prisma.user.update({ where: { id: row.userId }, data: { emailVerifiedAt: new Date(), ...(owner?.emailVerifiedAt || !owner?.oidcIssuer ? {} : { oidcIssuer: null, oidcSubject: null, sessionVersion: { increment: 1 } }) } });
  }

  /**
   * "Forgot password": generic answer whatever the address (no account oracle). Single-use token stored hashed, older pending
   * links of the user invalidated. Addresses under enforced SSO get nothing: a password could not be used to log in anyway.
   */
  async requestPasswordReset(emailRaw: string, ip: string, cookies?: Record<string, unknown>) {
    const email = normalizeEmail(emailRaw);
    this.throttleMailRequest('reset', email, ip);
    this.detach('password reset not sent', async () => {
      const user = await this.prisma.user.findUnique({ where: { email } });
      if (!user) { this.mailCapReached('reset', email); return; }
      if (!this.isKnownDevice(user, cookies?.[this.deviceCookieName(user.id)]) && this.mailCapReached('reset', email)) return; // a known browser of the owner is not held by the ceiling
      await this.sendPasswordReset(email, user);
    });
  }

  /**
   * Limits of the public "send me a mail" endpoints: one bucket per client (IP) and one per client and address, so a visitor who
   * used up their own allowance never blocks the owner of the address, who comes from another client.
   */
  private throttleMailRequest(kind: 'reset' | 'resend', email: string, ip: string) {
    const client = ipBucket(ip);
    const wait = Math.max(this.signups.take(`${kind}-ip:${client}`, MAIL_REQ_PER_IP / 3600, MAIL_REQ_PER_IP), this.signups.take(`${kind}:${client}|${email}`, MAIL_REQ_PER_CLIENT_ACCOUNT / 3600, MAIL_REQ_PER_CLIENT_ACCOUNT));
    if (wait) throw new TooManyRequestsException(wait, 'Too many requests');
  }

  /**
   * Ceiling on the mails one address receives per hour whatever the clients. Reaching it never changes the answer (it stays generic):
   * the mail is just not sent, and the log says so. One bucket per address, shared by reset and verification mails.
   */
  private mailCapReached(kind: 'reset' | 'resend', email: string): boolean {
    if (!this.signups.take(`mails:${email}`, MAIL_CAP_PER_ACCOUNT / 3600, MAIL_CAP_PER_ACCOUNT)) return false;
    this.log.warn(`${kind} mail skipped: hourly ceiling for one address reached`);
    return true;
  }

  /** The work behind {@link requestPasswordReset}, run after the answer. */
  private async sendPasswordReset(email: string, user: { id: string; language: string | null }) {
    if (await this.ssoEnforcedFor(email)) return;
    const token = randomToken();
    const row = await this.prisma.passwordReset.create({ data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + RESET_MINUTES * 60_000) } });
    try {
      await this.sendMail(email, passwordResetMail(mailLocale(user.language), `${config.publicUrl}/login/reset-password?token=${token}`, RESET_MINUTES));
    } catch (e) {
      // An older link stays valid (the answer was already sent: a mail outage must not show up as a difference between accounts).
      await this.prisma.passwordReset.delete({ where: { id: row.id } }).catch(() => undefined);
      this.log.error(`password reset mail not sent: ${(e as Error).message}`);
      return;
    }
    // Only once the new link is on its way: older pending links stop working.
    await this.prisma.passwordReset.deleteMany({ where: { userId: user.id, usedAt: null, id: { not: row.id } } });
  }

  /**
   * Sets the new password, revokes every session and pending link. Opens no session: an account with TOTP must still pass its
   * second factor at login. Clicking the link proves the address, so it also counts as e-mail verification.
   */
  async resetPassword(token: string, password: string, ip: string) {
    this.throttle(`reset-use:${ipBucket(ip)}`, 10 / 3600, 10);
    const row = await this.prisma.passwordReset.findUnique({ where: { tokenHash: sha256(token) } });
    if (!row || row.usedAt || row.expiresAt < new Date()) throw new NotFoundException('Reset link invalid or expired');
    const passwordHash = await this.hashPassword(password);
    const user = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.passwordReset.updateMany({ where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } }); // atomic single use
      if (!count) throw new NotFoundException('Reset link invalid or expired');
      await tx.passwordReset.deleteMany({ where: { userId: row.userId, usedAt: null } });
      const u = await tx.user.findUniqueOrThrow({ where: { id: row.userId }, select: { emailVerifiedAt: true } });
      return tx.user.update({
        where: { id: row.userId },
        data: { passwordHash, sessionVersion: { increment: 1 }, emailVerifiedAt: u.emailVerifiedAt ?? new Date(),
          // The address was not proven until now: whoever linked an identity before may be someone else, and must not keep a way in.
          ...(u.emailVerifiedAt ? {} : { oidcIssuer: null, oidcSubject: null }) },
        include: { memberships: { select: { organizationId: true } } },
      });
    });
    // The reset is committed: a failed audit write is logged, never reported as a failed reset (the link is already spent).
    for (const m of user.memberships) {
      await this.audit.log(m.organizationId, `user:${user.id}`, 'user.password_reset', user.id).catch((e: Error) => this.log.error(`audit user.password_reset for ${user.id}: ${e.message}`));
    }
    // Recovery path for accounts protected by a password only: the owner who just proved the address is not left behind a bucket filled by
    // others. With TOTP the mailbox alone must not lift anything: the bucket stays, and so does the TOTP bucket (never cleared here).
    if (!user.totpEnabled) this.attempts.clear(`fails:${user.email}`);
    return user;
  }

  /**
   * Change by the signed-in owner, who types the current password again. Every other session, device cookie and pending reset link ends;
   * the caller re-issues its own session. An account without a password (SSO only) gets its first one through the reset link, which proves the address.
   */
  async changePassword(userId: string, current: string, password: string) {
    this.throttle(`change-password:${userId}`, 5 / 300, 5);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    await this.assertNoSsoEnforced(user.email);
    if (!user.passwordHash) throw new HttpException({ statusCode: 409, message: 'This account has no password', code: 'no_password' }, HttpStatus.CONFLICT);
    if (!(await argon2.verify(user.passwordHash, current).catch(() => false))) throw new UnauthorizedException('Invalid credentials');
    if (current === password) throw new HttpException({ statusCode: 400, message: 'The new password must differ from the current one', code: 'same_password' }, HttpStatus.BAD_REQUEST);
    const passwordHash = await this.hashPassword(password);
    const changed = await this.prisma.$transaction(async (tx) => {
      // Only over the password that was checked: a reset or another change that landed meanwhile wins.
      const { count } = await tx.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash }, data: { passwordHash, sessionVersion: { increment: 1 } } });
      if (!count) throw new UnauthorizedException('Invalid credentials');
      await tx.passwordReset.deleteMany({ where: { userId, usedAt: null } });
      return tx.user.findUniqueOrThrow({ where: { id: userId }, include: { memberships: { select: { organizationId: true } } } });
    });
    // The change is committed: a failed audit write is logged, never reported as a failed change.
    for (const m of changed.memberships) {
      await this.audit.log(m.organizationId, `user:${userId}`, 'user.password_change', userId).catch((e: Error) => this.log.error(`audit user.password_change for ${userId}: ${e.message}`));
    }
    return changed;
  }

  /**
   * Login with throttling per client (IP) and per client and e-mail (SEC-09); constant work for unknown e-mails. Wrong guesses also
   * fill a per-account bucket (all clients): once full it refuses (429) only clients without a valid device cookie of that account,
   * so guesses spread over many addresses stay limited while the owner, who logged in before, is never locked out.
   */
  async login(emailRaw: string, password: string, totpCode: string | undefined, ip: string, cookies?: Record<string, unknown>) {
    const email = normalizeEmail(emailRaw);
    const client = ipBucket(ip);
    const wait = Math.max(this.attempts.take(`ip:${client}`, 30 / LOGIN_WINDOW_S, 30), this.attempts.take(`login:${client}|${email}`, 10 / LOGIN_WINDOW_S, 10));
    if (wait) throw new TooManyRequestsException(wait, 'Too many login attempts');
    // Before the password: accounts opened through SSO have none, and "wrong password" would hide the way in. It depends on the domain only, so it tells nothing about the account.
    await this.assertNoSsoEnforced(email);
    const user = await this.prisma.user.findUnique({ where: { email } });
    const raw = user ? cookies?.[this.deviceCookieName(user.id)] : undefined;
    const devKey = `devfails:${sha256(String(raw)).slice(0, 16)}`;
    // A known device that failed too often loses its bypass until the window passes.
    const known = !!user && this.isKnownDevice(user, raw) && !this.attempts.peek(devKey, DEVICE_FAILS / LOGIN_WINDOW_S, DEVICE_FAILS);
    if (!known) {
      // Reserved before the slow password check, so parallel guesses cannot all slip through a nearly full bucket; not counted again on failure.
      const accountWait = this.attempts.take(`fails:${email}`, LOGIN_FAILS_PER_ACCOUNT / LOGIN_WINDOW_S, LOGIN_FAILS_PER_ACCOUNT);
      if (accountWait) throw new TooManyRequestsException(accountWait, 'Too many login attempts');
    }
    const countFailure = () => {
      if (!known) return;
      this.attempts.take(`fails:${email}`, LOGIN_FAILS_PER_ACCOUNT / LOGIN_WINDOW_S, LOGIN_FAILS_PER_ACCOUNT);
      this.attempts.take(devKey, DEVICE_FAILS / LOGIN_WINDOW_S, DEVICE_FAILS);
    };
    this.dummyHash ??= this.hashPassword(randomToken());
    const ok = await argon2.verify(user?.passwordHash ?? (await this.dummyHash), password).catch(() => false);
    if (!user || !user.passwordHash || !ok) { countFailure(); throw new UnauthorizedException('Invalid credentials'); }
    if (config.requireEmailVerification && !user.emailVerifiedAt) throw new ForbiddenException({ statusCode: 403, message: 'E-mail not verified', emailNotVerified: true });
    if (user.totpEnabled) {
      if (!totpCode) throw new UnauthorizedException({ statusCode: 401, message: 'TOTP code required', totpRequired: true });
      this.throttleTotp(user.id); // own per-account bucket, shared with the other TOTP checks and never cleared by a reset
      if (!(await this.useSecondFactor(user, totpCode))) { countFailure(); throw new UnauthorizedException('Invalid TOTP code'); }
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return user;
  }

  // ---- Device cookie: tells the owner's usual browsers from strangers when the account bucket is full ----
  private deviceId(userId: string) {
    return sha256(`device-user:${userId}`).slice(0, 32);
  }

  /** One cookie per account, so a browser used for several accounts keeps them all. The name holds a hash, never the address. */
  deviceCookieName(userId: string) {
    return DEVICE_COOKIE_PREFIX + this.deviceId(userId).slice(0, 12);
  }

  private deviceMac(payload: string) {
    return createHmac('sha256', `device-cookie:${config.jwtSecret}`).update(payload).digest('base64url');
  }

  /** Changes with the password and the second factor: a reset, a password change or a TOTP change ends every device cookie of the account. */
  private credentialEpoch(u: DeviceUser) {
    return sha256(`${u.passwordHash ?? ''}|${u.totpEnabled ? 1 : 0}|${u.totpSecret ?? ''}`).slice(0, 16);
  }

  /** `<expiry ms>.<hash of the user id>.<credential epoch>.<HMAC>`: nothing readable about the account. */
  signDevice(user: DeviceUser, now = Date.now()) {
    const payload = `${now + DEVICE_DAYS * 86_400_000}.${this.deviceId(user.id)}.${this.credentialEpoch(user)}`;
    return `${payload}.${this.deviceMac(payload)}`;
  }

  /** True only for an untampered, unexpired cookie issued for this very account. */
  isKnownDevice(user: DeviceUser, raw: unknown, now = Date.now()): boolean {
    if (typeof raw !== 'string' || raw.length > 250) return false;
    const parts = raw.split('.');
    if (parts.length !== 4) return false;
    const [exp, id, epoch, mac] = parts;
    const expected = Buffer.from(this.deviceMac(`${exp}.${id}.${epoch}`));
    const given = Buffer.from(mac);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
    return /^\d+$/.test(exp) && Number(exp) > now && id === this.deviceId(user.id) && epoch === this.credentialEpoch(user);
  }

  /** Marks this browser as known for the account (called after a complete login: password, then TOTP when enabled). */
  issueDeviceCookie(res: Response, user: DeviceUser) {
    res.cookie(this.deviceCookieName(user.id), this.signDevice(user), { httpOnly: true, secure: secureCookies, sameSite: 'lax', path: DEVICE_COOKIE_PATH, maxAge: DEVICE_DAYS * 86_400_000 });
  }

  /**
   * FR-ORG-09: a verified domain with SSO enforced (and a live connection) forbids password login for its addresses.
   * The organization SSO is a paid module provided by ee/: without ee/ nothing is enforced (the provider is absent) and password login always works.
   */
  async ssoEnforcedFor(email: string): Promise<boolean> {
    return (await this.ssoEnforcement?.enforcedFor(email)) ?? false;
  }

  /** Whether some organization of the instance has its own SSO, enforced or not (it names none): the login page shows the way in without a refused password first. */
  async orgSsoOffered(): Promise<boolean> {
    return (await this.ssoEnforcement?.offered?.()) ?? false;
  }

  /** 403 `ssoRequired` for an address under enforced SSO: only the organization's SSO callback may open its session. */
  async assertNoSsoEnforced(email: string) {
    if (await this.ssoEnforcedFor(email)) throw new ForbiddenException({ statusCode: 403, message: 'Your organization requires single sign-on', ssoRequired: true });
  }

  /** Default organization for a fresh session: the oldest membership. */
  async defaultOrg(userId: string): Promise<string | undefined> {
    const m = await this.prisma.membership.findFirst({ where: { userId }, orderBy: { createdAt: 'asc' } });
    return m?.organizationId;
  }

  signToken(typ: TokenType, payload: Record<string, unknown>, expiresInSec: number) {
    return this.jwt.signAsync({ ...payload, typ }, { expiresIn: expiresInSec });
  }

  /** Verifies signature, expiry AND the token type; null on any failure. */
  async readToken<T extends Record<string, unknown>>(typ: TokenType, raw: unknown): Promise<(T & { sub?: string }) | null> {
    if (typeof raw !== 'string') return null;
    const p = await this.jwt.verifyAsync<T & { typ?: string }>(raw).catch(() => null);
    return p && p.typ === typ ? p : null;
  }

  /** `support` = operator acting as userId (FR-ORG-13); such a session lives at most until the grant expires. */
  async issueSession(res: Response, userId: string, orgId?: string, support?: { operatorId: string; expiresInSec: number }) {
    const ttl = support ? support.expiresInSec : SESSION_DAYS * 86_400;
    const { sessionVersion: sv } = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { sessionVersion: true } });
    const token = await this.signToken('session', { sub: userId, org: orgId, sv, ...(support ? { imp: support.operatorId } : {}) }, ttl);
    const opts = { sameSite: 'lax' as const, secure: secureCookies, path: '/', maxAge: ttl * 1000 };
    res.cookie(SESSION_COOKIE, token, { ...opts, httpOnly: true });
    res.cookie(CSRF_COOKIE, randomToken(24), { ...opts, httpOnly: false }); // double-submit: the SPA echoes it in X-CSRF-Token
  }

  /** Revokes every session of the user (logout, second factor change, SSO enforcement). */
  revokeSessions(userId: string) {
    return this.prisma.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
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
      return { kind: 'api_key', id: key.id, orgId: key.organizationId, projectId: key.projectId, scopes: key.scopes, createdBy: key.createdBy };
    }
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return null;
    const p = await this.readToken<{ org?: string; imp?: string; sv?: number }>('session', token);
    if (!p?.sub || !UUID.test(p.sub)) return null;
    const user = await this.prisma.user.findUnique({ where: { id: p.sub }, select: { sessionVersion: true } });
    if (!user || user.sessionVersion !== (p.sv ?? 0)) return null; // revoked (tokens issued before `sv` count as 0)
    if (!p.imp) return { kind: 'user', id: p.sub, orgId: p.org };
    return this.supportPrincipal(p.sub, p.org, p.imp);
  }

  /** Re-checked on every request: a revoked or expired grant, or a de-listed operator, ends the support session at once. */
  private async supportPrincipal(userId: string, orgId: string | undefined, operatorId: string): Promise<Principal | null> {
    if (!orgId || !UUID.test(orgId) || !UUID.test(operatorId)) return null;
    const [grant, op] = await Promise.all([
      this.prisma.supportAccessGrant.findFirst({ where: { organizationId: orgId, revokedAt: null, expiresAt: { gt: new Date() } }, orderBy: { expiresAt: 'desc' } }),
      this.prisma.user.findUnique({ where: { id: operatorId }, select: { email: true, emailVerifiedAt: true } }),
    ]);
    if (!grant || !op?.emailVerifiedAt || !config.operatorEmails.includes(op.email)) return null;
    return { kind: 'user', id: userId, orgId, support: { operatorId, expiresAt: grant.expiresAt.getTime() } };
  }

  async isOperator(userId: string): Promise<boolean> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { email: true, emailVerifiedAt: true } });
    return !!u?.emailVerifiedAt && config.operatorEmails.includes(u.email);
  }

  /** last_used_at, written at most once a minute per key. */
  private touchKey(id: string) {
    const now = Date.now();
    if (now - (this.keyUsed.get(id) ?? 0) < 60_000) return;
    this.keyUsed.set(id, now);
    this.prisma.apiKey.update({ where: { id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);
  }

  async me(userId: string, currentOrgId?: string, support?: Principal['support']) {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: { memberships: { include: { organization: true }, orderBy: { createdAt: 'asc' } } } });
    if (!user) throw new NotFoundException();
    const organizations = user.memberships.map((m) => ({ id: m.organizationId, name: m.organization.name, role: m.role }));
    return {
      user: { id: user.id, email: user.email, name: user.name, language: user.language, totpEnabled: user.totpEnabled, hasPassword: !!user.passwordHash, oidcLinked: !!user.oidcSubject, oidcProvider: user.oidcSubject && isGoogleIssuer(user.oidcIssuer) ? 'google' : null, ...(user.totpEnabled ? { backupCodesRemaining: user.totpBackupHashes.length } : {}) },
      organizations,
      currentOrganizationId: organizations.some((o) => o.id === currentOrgId) ? currentOrgId : organizations[0]?.id ?? null,
      tenancyMode: config.tenancyMode,
      /** Support banner (FR-ORG-13): non-null while an operator is acting as this user. */
      support: support ? { expiresAt: new Date(support.expiresAt).toISOString() } : null,
      /** Instance operator (OPERATOR_EMAILS, verified e-mail): shows the Administration section. Never during a support session. The routes check it again. */
      isOperator: !support && !!user.emailVerifiedAt && config.operatorEmails.includes(user.email),
    };
  }

  /** Generic token-bucket guard for public endpoints. */
  throttle(key: string, ratePerSec: number, burst: number) {
    const wait = this.attempts.take(key, ratePerSec, burst);
    if (wait) throw new TooManyRequestsException(wait, 'Too many requests');
  }

  /** Per-account throttle for the second factor after an OIDC login (no password step to slow guessing down). */
  throttleTotp(userId: string) {
    const wait = this.attempts.take(`totp:${userId}`, 5 / 300, 5);
    if (wait) throw new TooManyRequestsException(wait, 'Too many attempts');
  }

  // ---- TOTP (FR-PRJ-05) ----
  private totp(email: string, base32: string) {
    return new TOTP({ issuer: 'SheepTrack', label: email, secret: Secret.fromBase32(base32), algorithm: 'SHA1', digits: 6, period: 30 });
  }

  /** Valid code (±1 step) whose time step is newer than the last accepted one: a code works once (no replay). */
  async useTotp(user: { id: string; email: string; totpSecret: string | null }, code: string): Promise<boolean> {
    if (!user.totpSecret) return false;
    const delta = this.totp(user.email, decrypt(user.totpSecret)).validate({ token: code.replace(/\s/g, ''), window: 1 });
    if (delta === null) return false;
    const step = Math.floor(Date.now() / 30_000) + delta;
    const { count } = await this.prisma.user.updateMany({
      where: { id: user.id, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step },
    });
    return count === 1;
  }

  /** A current TOTP code (6 digits) or one unused backup code; a backup code is spent atomically, so two requests cannot use it twice. */
  async useSecondFactor(user: { id: string; email: string; totpSecret: string | null }, code: string): Promise<boolean> {
    const n = normalizeSecondFactor(code);
    if (/^\d{6}$/.test(n)) return this.useTotp(user, n);
    if (!BACKUP_SHAPE.test(n)) return false;
    const h = sha256(n);
    const count = await this.prisma.$executeRaw`UPDATE users SET totp_backup_hashes = array_remove(totp_backup_hashes, ${h}) WHERE id = ${user.id}::uuid AND ${h} = ANY(totp_backup_hashes)`;
    return count === 1;
  }

  async totpEnroll(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.totpEnabled) throw new HttpException('TOTP already enabled', HttpStatus.CONFLICT);
    const secret = new Secret({ size: 20 }).base32;
    await this.prisma.user.update({ where: { id: userId }, data: { totpSecret: encrypt(secret) } });
    return { secret, otpauthUrl: this.totp(user.email, secret).toString() };
  }

  async totpVerify(userId: string, code: string) {
    this.throttleTotp(userId); // like totpDisable and the login step: a stolen session must not guess codes without limit
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!user.totpSecret) throw new ForbiddenException('Call /auth/totp/enroll first');
    if (!(await this.useTotp(user, code))) throw new UnauthorizedException('Invalid TOTP code');
    const { codes, hashes } = generateBackupCodes();
    await this.prisma.user.update({ where: { id: userId }, data: { totpEnabled: true, totpBackupHashes: hashes, sessionVersion: { increment: 1 } } });
    return { totpEnabled: true, backupCodes: codes }; // the only time these are shown unless regenerated
  }

  /** New set of backup codes, replacing the old one (unused old codes stop working). Needs a current TOTP code from the app, not a backup code. */
  async totpRegenerateBackupCodes(userId: string, code: string) {
    this.throttleTotp(userId);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { memberships: { select: { organizationId: true } } } });
    if (!user.totpEnabled || !user.totpSecret) throw new HttpException('TOTP is not enabled', HttpStatus.CONFLICT);
    const n = normalizeSecondFactor(code);
    if (!/^\d{6}$/.test(n) || !(await this.useTotp(user, n))) throw new UnauthorizedException('Invalid TOTP code');
    const { codes, hashes } = generateBackupCodes();
    await this.prisma.user.update({ where: { id: userId }, data: { totpBackupHashes: hashes } });
    for (const m of user.memberships) await this.audit.log(m.organizationId, `user:${userId}`, 'user.totp_backup_codes_regenerate', userId);
    return { backupCodes: codes };
  }

  /** Needs a current code or a backup code; clears the secret and the backup codes. Like enabling, revokes every session (the caller re-issues its own). */
  async totpDisable(userId: string, code: string) {
    this.throttleTotp(userId);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { memberships: { select: { organizationId: true } } } });
    if (!user.totpEnabled || !user.totpSecret) throw new HttpException('TOTP is not enabled', HttpStatus.CONFLICT);
    if (!(await this.useSecondFactor(user, code))) throw new UnauthorizedException('Invalid TOTP code');
    await this.prisma.user.update({ where: { id: userId }, data: { totpEnabled: false, totpSecret: null, totpLastStep: null, totpBackupHashes: [], sessionVersion: { increment: 1 } } });
    for (const m of user.memberships) await this.audit.log(m.organizationId, `user:${userId}`, 'user.totp_disable', userId);
    return { totpEnabled: false };
  }

  /**
   * The organizations the user owns alone. One where they are the only member too can go with the account (`scheduleOwned`): its deletion is
   * scheduled with the usual grace period. Any other, or one with a renewing subscription, refuses the deletion (409 `last_owner`).
   * Returns the organizations to schedule.
   */
  private async soleOwnerOf(db: Pick<Tx, 'membership' | 'organization'>, ms: Array<{ organizationId: string; role: string }>, opts: { lock: boolean; scheduleOwned: boolean }) {
    const blocking: Array<{ id: string; name: string; soleMember: boolean; subscriptionActive?: boolean }> = [];
    const toSchedule: string[] = [];
    for (const m of ms.filter((x) => x.role === 'owner').sort((x, y) => (x.organizationId < y.organizationId ? -1 : 1))) {
      if (opts.lock) await lockOwners(db as Tx, m.organizationId);
      const [owners, members, org] = await Promise.all([
        db.membership.count({ where: { organizationId: m.organizationId, role: 'owner' } }),
        db.membership.count({ where: { organizationId: m.organizationId } }),
        db.organization.findUniqueOrThrow({ where: { id: m.organizationId }, select: { name: true, deletionScheduledAt: true, stripeSubscriptionId: true, billingStatus: true, cancelAtPeriodEnd: true } }),
      ]);
      if (owners > 1 || org.deletionScheduledAt) continue;
      const soleMember = members === 1;
      if (soleMember && opts.scheduleOwned && !renewing(org)) toSchedule.push(m.organizationId);
      else blocking.push({ id: m.organizationId, name: org.name, soleMember, ...(soleMember && renewing(org) ? { subscriptionActive: true } : {}) });
    }
    if (blocking.length) throw new HttpException({ statusCode: 409, message: 'Hand over ownership or delete these organizations first', code: 'last_owner', organizations: blocking }, HttpStatus.CONFLICT);
    return toSchedule;
  }

  /**
   * Deletes the account of `userId` after re-authentication: the password (or, for an account without one, its e-mail address typed again),
   * plus a TOTP code when two-factor is on. Refused (409 `last_owner`) while the user is the only owner of an organization that is not
   * already scheduled for deletion: they hand over ownership or request the organization's deletion first.
   */
  async deleteAccount(userId: string, input: { password?: string; code?: string; email?: string; deleteOwnedOrganizations?: boolean }) {
    const scheduleOwned = input.deleteOwnedOrganizations === true;
    const wait = this.attempts.take(`delete-account:${userId}`, 5 / 300, 5);
    if (wait) throw new TooManyRequestsException(wait, 'Too many attempts');
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException();
    if (user.passwordHash) {
      const ok = !!input.password && (await argon2.verify(user.passwordHash, input.password).catch(() => false));
      if (!ok) throw new UnauthorizedException('Invalid credentials');
    } else if (normalizeEmail(input.email ?? '') !== user.email) {
      throw new UnauthorizedException('Invalid confirmation');
    }
    // Checked before the TOTP step: a refusal here must not burn the one-time code.
    await this.soleOwnerOf(this.prisma, await this.prisma.membership.findMany({ where: { userId }, select: { organizationId: true, role: true } }), { lock: false, scheduleOwned });
    if (user.totpEnabled) {
      if (!input.code) throw new UnauthorizedException({ statusCode: 401, message: 'TOTP code required', totpRequired: true });
      if (!(await this.useTotp(user, input.code))) throw new UnauthorizedException('Invalid TOTP code');
    }
    const left = await this.prisma.$transaction(async (tx) => {
      const ms = await tx.membership.findMany({ where: { userId }, select: { organizationId: true, role: true }, orderBy: { organizationId: 'asc' } });
      // Same lock as demotions and removals, taken in a fixed order: a concurrent role change cannot leave an organization without owner.
      const toSchedule = await this.soleOwnerOf(tx, ms, { lock: true, scheduleOwned });
      const now = new Date(), scheduledAt = new Date(now.getTime() + config.orgDeletionGraceDays * 86_400_000);
      if (toSchedule.length) await tx.organization.updateMany({ where: { id: { in: toSchedule } }, data: { deletionRequestedAt: now, deletionScheduledAt: scheduledAt } });
      const revoked: Array<{ organizationId: string; revokedApiKeys: number; scheduledAt?: string }> = [];
      for (const m of ms) revoked.push({ organizationId: m.organizationId, revokedApiKeys: (await dropMembership(tx, m.organizationId, userId)).apiKeys, ...(toSchedule.includes(m.organizationId) ? { scheduledAt: scheduledAt.toISOString() } : {}) });
      await tx.user.delete({ where: { id: userId } }); // sessions, verification and reset tokens, comments and views go with it
      return revoked;
    });
    for (const { organizationId, scheduledAt, revokedApiKeys } of left) {
      if (scheduledAt) await this.audit.log(organizationId, `user:${userId}`, 'organization.deletion.request', organizationId, { scheduledAt, reason: 'last member deleted their account' });
      await this.audit.log(organizationId, `user:${userId}`, 'user.delete', userId, { revokedApiKeys });
    }
  }
}
