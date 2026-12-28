import { ForbiddenException, HttpException, HttpStatus, type Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { config, secureCookies } from '../config.js';
import type { PrismaService } from '../core/prisma.service.js';
import { safePath } from '../core/safe-path.js';
import type { User } from '../generated/prisma/client.js';
import type { AuthService } from './auth.service.js';
import { OIDC_COOKIE, OIDC_TOTP_COOKIE, type OidcChecks, type OidcClientConfig, type OidcService } from './oidc.service.js';

/** Shared by the instance-wide OIDC login (core) and the organization SSO login (ee/, module `sso`). */
export const FLOW_PATH = '/api/v1/auth';
export const TOTP_PATH = '/api/v1/auth/oidc';
export const flowCookie = { httpOnly: true, sameSite: 'lax' as const, secure: secureCookies };

/** Re-exported so ee/, which has no Express typings of its own, can type its handlers. */
export type OidcRequest = Request;
export type OidcResponse = Response;

/** `redirect`: page of the dashboard to open once signed in (see {@link safePath}). */
export interface OidcExtra { sso?: string; link?: string; redirect?: string }
/** What a step knows about the sign-in when it fails. `provider`: named in the message instead of "SSO" (instance login only). */
export type OidcFlow = Pick<OidcExtra, 'link' | 'redirect'> & { provider?: 'google' };
export interface OidcState extends OidcChecks, OidcExtra {}

/** Why a sign-in through a provider stopped. The dashboard turns the code into a sentence; nothing the provider wrote goes into the URL. */
export type OidcRefusalCode = 'expired' | 'cancelled' | 'failed' | 'unavailable' | 'account_exists' | 'no_account' | 'required' | 'no_org_sso' | 'unverified_domain'
  | 'email_unverified' | 'email_not_hosted' | 'too_many' | 'already_linked' | 'seats_exhausted';

export class OidcRefusal extends ForbiddenException {
  constructor(readonly code: OidcRefusalCode, message: string) { super(message); }
}

function refusalCode(e: unknown): OidcRefusalCode {
  if (e instanceof OidcRefusal) return e.code;
  if (e instanceof HttpException && e.getStatus() === HttpStatus.TOO_MANY_REQUESTS) return 'too_many';
  if (e instanceof ForbiddenException && (e.getResponse() as { ssoRequired?: boolean }).ssoRequired) return 'required';
  return 'unavailable';
}

/**
 * Runs one step of a sign-in through a provider. The browser is navigating: a JSON error would be the end of the road for the person, so
 * whatever goes wrong sends them back to the login page (the account page when they were linking an identity) with a code.
 * `work` fills `flow` as soon as it knows it.
 */
export async function oidcStep(res: Response, log: Logger, work: (flow: OidcFlow) => Promise<unknown>) {
  const flow: OidcFlow = {};
  try { await work(flow); } catch (e) {
    const code = refusalCode(e);
    if (code === 'unavailable') log.error(`sign-in not completed: ${(e as Error).message}`, (e as Error).stack);
    const q = new URLSearchParams({ sso: code });
    if (flow.provider) q.set('provider', flow.provider);
    if (flow.redirect && !flow.link) q.set('redirect', flow.redirect);
    res.redirect(`${flow.link ? '/account' : '/login'}?${q}`);
  }
}

export async function setOidcState(auth: AuthService, res: Response, checks: OidcChecks, extra: OidcExtra) {
  const signed = await auth.signToken('oidc-state', { ...checks, ...extra, redirect: safePath(extra.redirect) }, 600);
  res.cookie(OIDC_COOKIE, signed, { ...flowCookie, path: FLOW_PATH, maxAge: 600_000 });
}

/** Reads and clears the state cookie; only a token of type "oidc-state" is accepted (never a session). */
export async function takeOidcState(auth: AuthService, req: Request, res: Response): Promise<OidcState> {
  const raw = req.cookies?.[OIDC_COOKIE];
  res.clearCookie(OIDC_COOKIE, { path: FLOW_PATH });
  const state = await auth.readToken<OidcState & Record<string, unknown>>('oidc-state', raw);
  if (!state) throw new OidcRefusal('expired', 'OIDC flow expired');
  return state;
}

export function finishOidc(oidc: OidcService, log: Logger, req: Request, checks: OidcChecks, client?: OidcClientConfig) {
  return oidc.finish(new URL(req.originalUrl, config.publicUrl), checks, client).catch((err) => {
    log.warn(`callback failed: ${(err as Error).message}`);
    throw new OidcRefusal((err as { error?: string }).error === 'access_denied' ? 'cancelled' : 'failed', 'OIDC authentication failed');
  });
}

/** TOTP accounts do not get a session straight from the IdP: a short-lived pending token waits for the code. */
export async function finishOidcLogin(auth: AuthService, prisma: PrismaService, res: Response, user: User, orgId?: string, redirect?: string) {
  const target = safePath(redirect);
  if (user.totpEnabled) {
    const pending = await auth.signToken('oidc-totp', { sub: user.id, org: orgId }, 300);
    res.cookie(OIDC_TOTP_COOKIE, pending, { ...flowCookie, path: TOTP_PATH, maxAge: 300_000 });
    return res.redirect(`/login/totp${target ? `?${new URLSearchParams({ redirect: target })}` : ''}`);
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await auth.issueSession(res, user.id, orgId);
  auth.issueDeviceCookie(res, user);
  res.redirect(target ?? '/');
}
