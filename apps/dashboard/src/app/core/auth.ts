import { Injectable, effect, inject, signal } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, Connectivity } from './api';
import { User } from './models';

@Injectable({ providedIn: 'root' })
export class Auth {
  private readonly api = inject(AuthApi);
  private readonly router = inject(Router);
  /** undefined = not resolved yet, null = signed out. */
  readonly user = signal<User | null | undefined>(undefined);
  private pending?: Promise<User | null>;

  constructor() {
    const net = inject(Connectivity);
    effect(() => {
      if (net.unauthorized() > 0 && this.user()) { this.user.set(null); void this.router.navigate(['/login']); }
    });
  }

  /** Resolves the session once (GET /me); later calls reuse the result. */
  ensure(): Promise<User | null> {
    this.pending ??= firstValueFrom(this.api.me())
      .catch(() => null)
      .then((u) => { this.user.set(u); return u; });
    return this.pending;
  }

  setUser(u: User | null): void { this.user.set(u); this.pending = Promise.resolve(u); }

  async logout(): Promise<void> {
    await firstValueFrom(this.api.logout()).catch(() => undefined);
    this.setUser(null);
    await this.router.navigate(['/login']);
  }
}

export const authGuard: CanActivateFn = async (_r, state) => {
  const auth = inject(Auth), router = inject(Router);
  return (await auth.ensure()) ? true : router.createUrlTree(['/login'], { queryParams: { redirect: state.url } });
};
