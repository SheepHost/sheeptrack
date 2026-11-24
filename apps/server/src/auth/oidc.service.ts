import { Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import * as oidc from 'openid-client';
import { config } from '../config.js';
import { safeFetch } from '../core/ssrf.js';

export const OIDC_COOKIE = 'st_oidc';
/** Pending second factor after a successful OIDC login (short-lived, typ "oidc-totp"). */
export const OIDC_TOTP_COOKIE = 'st_oidc_totp';
/**
 * Auto-linking an OIDC identity to an existing local account by e-mail is an account-takeover vector: allowed only
 * when the IdP vouches for the e-mail and is the configured issuer. Callers must additionally refuse accounts that
 * already have a password or an active TOTP (those link explicitly, from an authenticated session).
 */
export function canAutoLink(info: { issuer: string; email?: string; emailVerified: boolean }, configuredIssuer: string | undefined): boolean {
  const norm = (u: string) => u.replace(/\/+$/, '');
  return !!info.email && info.emailVerified === true && !!configuredIssuer && norm(info.issuer) === norm(configuredIssuer);
}

/** A local account is never linked implicitly when it has a password, an active TOTP or an unverified e-mail (pre-hijacking). */
export const implicitLinkAllowed = (u: { passwordHash: string | null; totpEnabled: boolean; emailVerifiedAt: Date | null }) =>
  !u.passwordHash && !u.totpEnabled && !!u.emailVerifiedAt;

export const oidcRedirectUri = () => `${config.publicUrl}/api/v1/auth/oidc/callback`;
export const ssoRedirectUri = () => `${config.publicUrl}/api/v1/auth/sso/callback`;

export interface OidcClientConfig { issuer: string; clientId: string; clientSecret: string; /** tenant-supplied issuer: https only, public hosts only, no redirects */ restricted?: boolean }
export interface OidcChecks { verifier: string; state: string; nonce: string }

/** Generic OIDC (authorization code + PKCE), Pocket ID being the reference provider (FR-PRJ-06). Also serves per-organization SSO. */
@Injectable()
export class OidcService {
  private readonly cfgs = new Map<string, Promise<oidc.Configuration>>();

  private configuration(o: OidcClientConfig | undefined = config.oidc): Promise<oidc.Configuration> {
    if (!o) throw new NotFoundException('OIDC is not configured');
    // The secret itself (hashed) and the restricted flag are part of the key: rotating to a same-length secret must not keep serving the old one.
    const k = `${o.issuer}|${o.clientId}|${createHash('sha256').update(o.clientSecret).digest('hex')}|${o.restricted ? 'r' : 'i'}`;
    let c = this.cfgs.get(k);
    if (!c) {
      const issuer = new URL(o.issuer);
      const opts = o.restricted ? { [oidc.customFetch]: safeFetch } : issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined;
      c = oidc.discovery(issuer, o.clientId, o.clientSecret, undefined, opts)
        .catch((err) => { this.cfgs.delete(k); throw err; });
      this.cfgs.set(k, c);
    }
    return c;
  }

  async start(client?: OidcClientConfig, redirectUri = oidcRedirectUri()) {
    const cfg = await this.configuration(client);
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(cfg, {
      redirect_uri: redirectUri, scope: 'openid email profile', state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    });
    return { url: url.href, checks: { verifier, state, nonce } };
  }

  async finish(currentUrl: URL, checks: OidcChecks, client?: OidcClientConfig) {
    const cfg = await this.configuration(client);
    const tokens = await oidc.authorizationCodeGrant(cfg, currentUrl, { pkceCodeVerifier: checks.verifier, expectedState: checks.state, expectedNonce: checks.nonce });
    const claims = tokens.claims();
    if (!claims) throw new Error('No ID token');
    return {
      issuer: claims.iss,
      subject: claims.sub,
      email: typeof claims.email === 'string' ? claims.email : undefined,
      emailVerified: claims.email_verified === true, // fail closed: absent claim = unverified
      name: typeof claims.name === 'string' ? claims.name : undefined,
    };
  }
}
