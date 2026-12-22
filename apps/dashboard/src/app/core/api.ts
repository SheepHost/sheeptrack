import { HttpClient, HttpErrorResponse, HttpEventType, HttpInterceptorFn } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { catchError, tap, throwError } from 'rxjs';
import { AuthConfig, Me, NewProject, Organization, Project, ProjectPatch, VerificationRequired } from './models';

export const API = '/api/v1';
/** Encodes an id (or token) before it is interpolated into a path: an id holding `?` or `#` must stay one path segment and never open a query string. */
export const seg = (id: string): string => encodeURIComponent(id);

/**
 * Single choke point for every API path. Callers wrap each interpolated id in `seg()`; the path may carry one legitimate query string
 * (`?a=1`), but a `#` never belongs in it, and control characters, dot-segments and encoded separators (client-side path traversal) are refused.
 */
export const apiUrl = (path: string) => {
  const raw = path.split(/[?#]/)[0];
  // Browsers drop tab/CR/LF inside URLs, so "/.\t./" would become "/../": reject controls, then compare with what the URL parser really resolves.
  const resolved = new URL(`${API}${path}`, 'http://x').pathname;
  if (/[\x00-\x20\x7f\\#]/.test(path) || /%2f|%5c|%00/i.test(raw) || resolved !== `${API}${raw}` || /(^|\/)(\.|%2e){1,2}(\/|$)/i.test(raw)) throw new Error('Invalid API path');
  return `${API}${path}`;
};

const readCookie = (name: string): string | null => {
  const prefix = `${name}=`;
  const hit = document.cookie.split('; ').find((c) => c.startsWith(prefix));
  if (!hit) return null;
  try { return decodeURIComponent(hit.slice(prefix.length)); } catch { return null; }
};

/** Network health, fed by the interceptor and shown by <st-offline-banner>. */
@Injectable({ providedIn: 'root' })
export class Connectivity {
  readonly offline = signal(typeof navigator !== 'undefined' && !navigator.onLine);
  /** Emitted on 401 so the auth service can drop the session without a circular import. */
  readonly unauthorized = signal(0);
  /** Last 402 `module_required` answer: the premium module the organization does not have. Read by the entitlements. */
  readonly moduleRequired = signal<{ module: string; n: number } | null>(null);
  /** Last 403 `capability_required` answer: the custom role of the user took that capability away. The shell explains it in a toast. */
  readonly capabilityDenied = signal<{ capability: string; n: number } | null>(null);
  constructor() {
    addEventListener('offline', () => this.offline.set(true));
    addEventListener('online', () => this.offline.set(false));
  }
  async retry(): Promise<void> {
    try { this.offline.set(!(await fetch('/healthz', { cache: 'no-store' })).ok); } catch { this.offline.set(true); }
  }
}

/** Requests to this API (`/api/v1` and below, not `/api/v10` or `/api/v1evil`). */
const isApi = (url: string): boolean => url === API || url.startsWith(`${API}/`) || url.startsWith(`${API}?`);
/** CSRF double-submit (header X-CSRF-Token from the `st_csrf` cookie) on unsafe methods + connectivity tracking. */
export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  if (!isApi(req.url)) return next(req);
  const net = inject(Connectivity);
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const csrf = unsafe ? readCookie('st_csrf') : null;
  const r = req.clone({ withCredentials: true, setHeaders: csrf ? { 'X-CSRF-Token': csrf } : {} });
  return next(r).pipe(
    tap({ next: (e) => e.type === HttpEventType.Response && net.offline.set(false) }),
    catchError((e: HttpErrorResponse) => {
      net.offline.set(e.status === 0); // any answer, even an error, means the connection is back
      // Under /auth a 401 is an answer (wrong password, TOTP needed, and also "Invalid TOTP code" on the authenticated verify/disable calls): it must not sign the user out.
      // Same for a share link that asks for its password (/share/): the person may be signed in to their own account meanwhile.
      if (e.status === 401 && !req.url.includes('/auth/') && !req.url.includes('/api/v1/share/')) net.unauthorized.update((n) => n + 1);
      if (e.status === 402 && e.error?.error === 'module_required' && typeof e.error.module === 'string') net.moduleRequired.update((p) => ({ module: e.error.module, n: (p?.n ?? 0) + 1 }));
      if (e.status === 403 && e.error?.error === 'capability_required' && typeof e.error.capability === 'string') net.capabilityDenied.update((p) => ({ capability: e.error.capability, n: (p?.n ?? 0) + 1 }));
      return throwError(() => e);
    }),
  );
};

/** Credentials kept in memory between the password step and the 2FA step (never persisted). */
@Injectable({ providedIn: 'root' })
export class PendingLogin { creds: { email: string; password: string } | null = null; }

export interface InvitationInfo { organization: string; email: string; state: 'open' | 'accepted' | 'expired' }

@Injectable({ providedIn: 'root' })
export class AuthApi {
  private readonly http = inject(HttpClient);
  config() { return this.http.get<AuthConfig>(apiUrl('/auth/config')); }
  /** A 401 with `totpRequired: true` means: call again with the TOTP code. */
  login(email: string, password: string, totp?: string) { return this.http.post<Me>(apiUrl('/auth/login'), { email, password, ...(totp ? { totp } : {}) }); }
  signup(b: { email: string; password: string; name?: string; organizationName?: string; language?: 'fr' | 'en' }) { return this.http.post<Me | VerificationRequired>(apiUrl('/auth/signup'), b); }
  logout() { return this.http.post<void>(apiUrl('/auth/logout'), {}); }
  me() { return this.http.get<Me>(apiUrl('/me')); }
  /** Tells the server the language of the e-mails this person receives. */
  setLanguage(language: 'fr' | 'en') { return this.http.put<{ language: 'fr' | 'en' }>(apiUrl('/me/language'), { language }); }
  switchOrg(organizationId: string) { return this.http.post<Me>(apiUrl('/me/switch-org'), { organizationId }); }
  totpEnroll() { return this.http.post<{ secret: string; otpauthUrl: string }>(apiUrl('/auth/totp/enroll'), {}); }
  /** The backup codes come back once, with the confirmation. */
  totpVerify(code: string) { return this.http.post<{ totpEnabled: boolean; backupCodes: string[] }>(apiUrl('/auth/totp/verify'), { code }); }
  /** Replaces the backup codes; needs a current code from the authenticator app. */
  totpBackupCodes(code: string) { return this.http.post<{ backupCodes: string[] }>(apiUrl('/auth/totp/backup-codes'), { code }); }
  totpDisable(code: string) { return this.http.post<{ totpEnabled: boolean }>(apiUrl('/auth/totp/disable'), { code }); }
  /** 401 = wrong current password, 400 `same_password`, 403 `ssoRequired`. The other sessions end; this one stays. */
  changePassword(currentPassword: string, password: string) { return this.http.post<void>(apiUrl('/auth/change-password'), { currentPassword, password }); }
  /** 401 = wrong password/e-mail/code (or `totpRequired`), 409 `last_owner` = `organizations` lists what blocks the deletion. */
  deleteAccount(b: { password?: string; code?: string; email?: string; deleteOwnedOrganizations?: boolean }) { return this.http.post<void>(apiUrl('/auth/delete-account'), b); }
  /** What the link holds, readable without a session. 404 = unknown, revoked or replaced link. */
  invitation(token: string) { return this.http.get<InvitationInfo>(apiUrl(`/invitations/${seg(token)}`)); }
  acceptInvitation(b: { token: string; password?: string; name?: string; language?: 'fr' | 'en' }) { return this.http.post<Me>(apiUrl('/invitations/accept'), b); }
  /** Full-page redirect: the server performs the OIDC dance and sets the session cookie. */
  oidcUrl(redirect = '/') { return apiUrl(`/auth/oidc/login${redirect === '/' ? '' : `?${new URLSearchParams({ redirect })}`}`); }
  /** Same, through the provider of the organization that owns the domain of this address. */
  ssoUrl(email: string, redirect = '/') { return apiUrl(`/auth/sso/login?${new URLSearchParams({ email, ...(redirect === '/' ? {} : { redirect }) })}`); }
  /** Explicit link of the IdP identity to the signed-in account: returns the IdP URL to navigate to (the callback redirects to `/account?sso=<result>`). */
  oidcLink() { return this.http.post<{ url: string }>(apiUrl('/me/oidc/link'), {}); }
}

@Injectable({ providedIn: 'root' })
export class OrganizationsApi {
  private readonly http = inject(HttpClient);
  list() { return this.http.get<Organization[]>(apiUrl('/organizations')); }
}

@Injectable({ providedIn: 'root' })
export class ProjectsApi {
  private readonly http = inject(HttpClient);
  /** Lists the projects of the session's current organization. */
  list() { return this.http.get<Project[]>(apiUrl('/projects')); }
  create(p: NewProject) { return this.http.post<Project>(apiUrl('/projects'), p); }
  update(id: string, p: ProjectPatch) { return this.http.patch<Project>(apiUrl(`/projects/${seg(id)}`), p); }
  /** Paid module extended_replay: days of replay kept beyond the base 90 (91..730), or null to remove the setting. */
  setExtendedReplay(id: string, days: number | null) {
    const url = apiUrl(`/projects/${seg(id)}/extended-replay`);
    return days === null ? this.http.delete<ExtendedReplay>(url) : this.http.put<ExtendedReplay>(url, { days });
  }
}
export interface ExtendedReplay { id: string; retentionReplayDays: number; retentionReplayExtendedDays: number | null }
