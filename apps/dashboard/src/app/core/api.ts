import { HttpClient, HttpErrorResponse, HttpEventType, HttpInterceptorFn } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { catchError, tap, throwError } from 'rxjs';
import { LoginResult, NewProject, Organization, Project, User } from './models';

export const API = '/api/v1';
export const apiUrl = (path: string) => `${API}${path}`;

const readCookie = (name: string): string | null => {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
};

/** Network health, fed by the interceptor and shown by <st-offline-banner>. */
@Injectable({ providedIn: 'root' })
export class Connectivity {
  readonly offline = signal(typeof navigator !== 'undefined' && !navigator.onLine);
  /** Emitted on 401 so the auth service can drop the session without a circular import. */
  readonly unauthorized = signal(0);
  constructor() {
    addEventListener('offline', () => this.offline.set(true));
    addEventListener('online', () => this.offline.set(false));
  }
  async retry(): Promise<void> {
    try { this.offline.set(!(await fetch('/healthz', { cache: 'no-store' })).ok); } catch { this.offline.set(true); }
  }
}

/** CSRF double-submit (header X-CSRF-Token from the `csrf` cookie) on unsafe methods + connectivity tracking. */
export const apiInterceptor: HttpInterceptorFn = (req, next) => {
  if (!req.url.startsWith(API)) return next(req);
  const net = inject(Connectivity);
  const unsafe = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const csrf = unsafe ? readCookie('csrf') : null;
  const r = req.clone({ withCredentials: true, setHeaders: csrf ? { 'X-CSRF-Token': csrf } : {} });
  return next(r).pipe(
    tap({ next: (e) => e.type === HttpEventType.Response && net.offline.set(false) }),
    catchError((e: HttpErrorResponse) => {
      if (e.status === 0) net.offline.set(true);
      if (e.status === 401 && !req.url.includes('/auth/')) net.unauthorized.update((n) => n + 1);
      return throwError(() => e);
    }),
  );
};

@Injectable({ providedIn: 'root' })
export class AuthApi {
  private readonly http = inject(HttpClient);
  login(email: string, password: string) { return this.http.post<LoginResult>(apiUrl('/auth/login'), { email, password }); }
  verifyTotp(code: string) { return this.http.post<LoginResult>(apiUrl('/auth/2fa'), { code }); }
  logout() { return this.http.post<void>(apiUrl('/auth/logout'), {}); }
  me() { return this.http.get<User>(apiUrl('/me')); }
  /** Full-page redirect: the server performs the OIDC dance and sets the session cookie. */
  oidcUrl(redirect = '/') { return `${apiUrl('/auth/oidc/login')}?redirect=${encodeURIComponent(redirect)}`; }
}

@Injectable({ providedIn: 'root' })
export class OrganizationsApi {
  private readonly http = inject(HttpClient);
  list() { return this.http.get<Organization[]>(apiUrl('/organizations')); }
}

@Injectable({ providedIn: 'root' })
export class ProjectsApi {
  private readonly http = inject(HttpClient);
  list(organizationId?: string | null) {
    return this.http.get<Project[]>(apiUrl('/projects'), { params: organizationId ? { organization_id: organizationId } : {} });
  }
  create(p: NewProject) { return this.http.post<Project>(apiUrl('/projects'), p); }
}
