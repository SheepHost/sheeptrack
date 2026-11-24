import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, Connectivity } from './api';
import { Me, User } from './models';

@Injectable({ providedIn: 'root' })
export class Auth {
  private readonly api = inject(AuthApi);
  private readonly router = inject(Router);
  /** undefined = not resolved yet, null = signed out. */
  readonly user = signal<User | null | undefined>(undefined);
  /** Organization the server session is bound to (tenant of every request). */
  readonly sessionOrg = signal<string | null>(null);
  readonly tenancy = signal<'single' | 'multi'>('single');
  private pending?: Promise<User | null>;

  constructor() {
    const net = inject(Connectivity);
    // React to *new* 401s only: a stale counter must not sign out a user who has just logged in again.
    let seen = net.unauthorized();
    effect(() => {
      const n = net.unauthorized();
      if (n === seen) return;
      seen = n;
      // setMe also resets the cached session, so authGuard (e.g. on Back) asks the server again instead of reusing the old user.
      if (untracked(() => this.user())) { this.setMe(null); void this.router.navigate(['/login'], { queryParams: { redirect: this.router.url } }); }
    });
  }

  /** Resolves the session once (GET /me); later calls reuse the result. */
  ensure(): Promise<User | null> {
    // Only a 401 means "signed out". A 5xx / network error must not log a valid session out nor be cached as such.
    if (!this.pending) {
      // A setMe() that lands while /me is slow (login, logout, 401) replaced `pending`: what it cached wins over this late answer.
      const p: Promise<User | null> = firstValueFrom(this.api.me()).then((m) => {
        if (this.pending !== p) return this.user() ?? null;
        this.setMe(m); return m?.user ?? null;
      }, (e: unknown) => {
        if (this.pending !== p) return this.user() ?? null;
        if (e instanceof HttpErrorResponse && e.status !== 401) { this.pending = undefined; return null; }
        this.setMe(null); return null;
      });
      this.pending = p;
    }
    return this.pending;
  }

  setMe(m: Me | null): void {
    this.user.set(m?.user ?? null); this.sessionOrg.set(m?.currentOrganizationId ?? null); if (m) this.tenancy.set(m.tenancyMode);
    this.pending = Promise.resolve(m?.user ?? null);
  }

  async logout(): Promise<void> {
    await firstValueFrom(this.api.logout()).catch(() => undefined);
    this.setMe(null);
    await this.router.navigate(['/login']);
  }
}

export const authGuard: CanActivateFn = async (_r, state) => {
  const auth = inject(Auth), router = inject(Router);
  return (await auth.ensure()) ? true : router.createUrlTree(['/login'], { queryParams: { redirect: state.url } });
};
