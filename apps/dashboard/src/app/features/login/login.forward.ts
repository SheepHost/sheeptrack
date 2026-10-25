/**
 * Where the server sends visitors that the root router cannot show without a session:
 *  - e-mail link `/verify-email?token=...`  -> /login/verify-email
 *  - OIDC login of a TOTP account `/?totp=required` -> /login/totp
 * The auth guard turns both into `/login?redirect=<original url>`; this maps that redirect to the right screen.
 */
export function forwardTarget(redirect: string | undefined): { path: string[]; queryParams?: Record<string, string> } | null {
  if (!redirect) return null;
  let u: URL;
  try { u = new URL(redirect, 'http://x'); } catch { return null; }
  if (u.pathname === '/verify-email') return { path: ['/login', 'verify-email'], queryParams: { token: u.searchParams.get('token') ?? '' } };
  if (u.searchParams.get('totp') === 'required') return { path: ['/login', 'totp'] };
  return null;
}
