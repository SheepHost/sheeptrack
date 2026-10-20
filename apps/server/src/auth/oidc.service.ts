import { Injectable, NotFoundException } from '@nestjs/common';
import * as oidc from 'openid-client';
import { config } from '../config.js';

export const OIDC_COOKIE = 'st_oidc';
/**
 * Auto-linking an OIDC identity to an existing local account by e-mail is an account-takeover vector: allowed only
 * when the IdP vouches for the e-mail and is the configured issuer. Otherwise the user must log in with password (+ TOTP).
 */
export function canAutoLink(info: { issuer: string; email?: string; emailVerified: boolean }, configuredIssuer: string | undefined): boolean {
  const norm = (u: string) => u.replace(/\/+$/, '');
  return !!info.email && info.emailVerified === true && !!configuredIssuer && norm(info.issuer) === norm(configuredIssuer);
}

export const oidcRedirectUri = () => `${config.publicUrl}/api/v1/auth/oidc/callback`;

/** Generic OIDC (authorization code + PKCE), Pocket ID being the reference provider (FR-PRJ-06). */
@Injectable()
export class OidcService {
  private cfg?: Promise<oidc.Configuration>;

  private configuration(): Promise<oidc.Configuration> {
    const o = config.oidc;
    if (!o) throw new NotFoundException('OIDC is not configured');
    const issuer = new URL(o.issuer);
    this.cfg ??= oidc.discovery(issuer, o.clientId, o.clientSecret, undefined,
      issuer.protocol === 'http:' ? { execute: [oidc.allowInsecureRequests] } : undefined)
      .catch((err) => { this.cfg = undefined; throw err; });
    return this.cfg;
  }

  async start() {
    const cfg = await this.configuration();
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const url = oidc.buildAuthorizationUrl(cfg, {
      redirect_uri: oidcRedirectUri(), scope: 'openid email profile', state, nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier), code_challenge_method: 'S256',
    });
    return { url: url.href, checks: { verifier, state, nonce } };
  }

  async finish(currentUrl: URL, checks: { verifier: string; state: string; nonce: string }) {
    const cfg = await this.configuration();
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
