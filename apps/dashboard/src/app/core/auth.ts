import { HttpErrorResponse } from '@angular/common/http';
import { Injectable, effect, inject, signal, untracked } from '@angular/core';
import { CanActivateFn, CanMatchFn, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, Connectivity } from './api';
import { I18n } from './i18n';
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
  /** Shows the Administration section. Cosmetic: the server re-checks on every operator route. */
  readonly isOperator = signal(false);
  /** The last GET /me failed for another reason than a 401 (network, 5xx): we do not know whether the session is valid. */
  readonly unavailable = signal(false);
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
      if (untracked(() => this.user())) { this.setMe(null); void this.router.navigate(['/login'], { queryParams: { redirect: this.router.url, expired: 1 } }); }
    });
    // The server writes some e-mails (scheduled reports) in the person's language: keep it on the account, once per person and language.
    const i18n = inject(I18n);
    let told = '';
    effect(() => {
      const u = this.user(), lang = i18n.lang();
      if (!u) { told = ''; return; }
      const key = `${u.id}:${lang}`;
      if (u.locale === lang || told === key) return;
      told = key;
      // A support session or an older server refuses: nothing to show for it, the e-mails stay in English.
      untracked(() => this.api.setLocale(lang).subscribe({
        // What the account holds now: going back to the first language later is a change again.
        next: () => this.user.update((x) => (x && x.id === u.id ? { ...x, locale: lang } : x)),
        error: () => undefined,
      }));
    });
  }

  /** Resolves the session once (GET /me); later calls reuse the result. */
  ensure(): Promise<User | null> {
    // Only a 401 means "signed out". A 5xx / network error must not log a valid session out nor be cached as such.
    if (!this.pending) {
      // A setMe() that lands while /me is slow (login, logout, 401) replaced `pending`: what it cached wins over this late answer.
      const p: Promise<User | null> = firstValueFrom(this.api.me()).then((m) => {
        if (this.pending !== p) return this.user() ?? null;
        this.unavailable.set(false); this.setMe(m); return m?.user ?? null;
      }, (e: unknown) => {
        if (this.pending !== p) return this.user() ?? null;
        if (e instanceof HttpErrorResponse && e.status !== 401) { this.pending = undefined; this.unavailable.set(true); return null; }
        this.unavailable.set(false); this.setMe(null); return null;
      });
      this.pending = p;
    }
    return this.pending;
  }

  setMe(m: Me | null): void {
    this.user.set(m?.user ?? null); this.sessionOrg.set(m?.currentOrganizationId ?? null); if (m) this.tenancy.set(m.tenancyMode);
    this.isOperator.set(!!m?.isOperator);
    this.pending = Promise.resolve(m?.user ?? null);
  }

  async logout(): Promise<void> {
    await firstValueFrom(this.api.logout()).catch(() => undefined);
    this.setMe(null);
    await this.router.navigate(['/login']);
  }
}

/**
 * Administration is for the instance operator only. A `canMatch` that says no lets the router go on to the next route (`**`, the 404 page):
 * the section's code is never downloaded and its address answers like any unknown page, whoever asks.
 * canMatch runs before the parent's authGuard, so it resolves the session itself.
 */
export const operatorGuard: CanMatchFn = async () => {
  const auth = inject(Auth);
  return !!(await auth.ensure()) && auth.isOperator();
};

export const authGuard: CanActivateFn = async (_r, state) => {
  const auth = inject(Auth), router = inject(Router);
  if (await auth.ensure()) return true;
  // Not signed out, just unreachable (network, 5xx): a screen to retry on, not the login form.
  return router.createUrlTree([auth.unavailable() ? '/unavailable' : '/login'], { queryParams: { redirect: state.url } });
};
