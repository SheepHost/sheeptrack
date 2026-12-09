import { ForbiddenException, type Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { config, secureCookies } from '../config.js';
import type { PrismaService } from '../core/prisma.service.js';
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

export interface OidcState extends OidcChecks { sso?: string; link?: string }

export async function setOidcState(auth: AuthService, res: Response, checks: OidcChecks, extra: { sso?: string; link?: string }) {
  const signed = await auth.signToken('oidc-state', { ...checks, ...extra }, 600);
  res.cookie(OIDC_COOKIE, signed, { ...flowCookie, path: FLOW_PATH, maxAge: 600_000 });
}

/** Reads and clears the state cookie; only a token of type "oidc-state" is accepted (never a session). */
export async function takeOidcState(auth: AuthService, req: Request, res: Response): Promise<OidcState> {
  const raw = req.cookies?.[OIDC_COOKIE];
  res.clearCookie(OIDC_COOKIE, { path: FLOW_PATH });
  const state = await auth.readToken<OidcState & Record<string, unknown>>('oidc-state', raw);
  if (!state) throw new ForbiddenException('OIDC flow expired');
  return state;
}

export function finishOidc(oidc: OidcService, log: Logger, req: Request, checks: OidcChecks, client?: OidcClientConfig) {
  return oidc.finish(new URL(req.originalUrl, config.publicUrl), checks, client).catch((err) => {
    log.warn(`callback failed: ${(err as Error).message}`);
    throw new ForbiddenException('OIDC authentication failed');
  });
}

/** TOTP accounts do not get a session straight from the IdP: a short-lived pending token waits for the code. */
export async function finishOidcLogin(auth: AuthService, prisma: PrismaService, res: Response, user: User, orgId?: string) {
  if (user.totpEnabled) {
    const pending = await auth.signToken('oidc-totp', { sub: user.id, org: orgId }, 300);
    res.cookie(OIDC_TOTP_COOKIE, pending, { ...flowCookie, path: TOTP_PATH, maxAge: 300_000 });
    return res.redirect('/?totp=required');
  }
  await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await auth.issueSession(res, user.id, orgId);
  auth.issueDeviceCookie(res, user);
  res.redirect('/');
}
