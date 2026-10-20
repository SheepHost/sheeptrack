import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

/** Only same-origin absolute paths are valid post-login targets (prevents open redirects). */
export const safeRedirect = (r: string | undefined): string => (r && r.startsWith('/') && !r.startsWith('//') ? r : '/');

@Component({
  selector: 'st-login-page',
  imports: [AuthCard, Input, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('auth.login.title')">
      <form class="stack" (submit)="submit($event)" novalidate>
        <st-input [label]="t('auth.email')" type="email" autocomplete="username" [required]="true" [(value)]="email" />
        <st-input [label]="t('auth.password')" type="password" autocomplete="current-password" [required]="true" [(value)]="password" [error]="error()" />
        <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('auth.login.submit') }}</button>
      </form>
      <a st-button [href]="oidc" class="oidc">{{ t('auth.oidc') }}</a>
    </st-auth-card>
  `,
  styles: `.oidc { width: 100%; }`,
})
export class LoginPage {
  /** `?redirect=` query param, bound by withComponentInputBinding. */
  readonly redirect = input<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  protected readonly t = inject(I18n).t;
  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly oidc = this.api.oidcUrl();

  protected async submit(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    this.error.set('');
    if (!this.email() || !this.password()) { this.error.set(this.t('auth.required')); return; }
    this.busy.set(true);
    try {
      const res = await firstValueFrom(this.api.login(this.email(), this.password()));
      const target = safeRedirect(this.redirect());
      if (res.requires_2fa) { await this.router.navigate(['/2fa'], { queryParams: { redirect: target } }); return; }
      this.auth.setUser(res.user ?? (await firstValueFrom(this.api.me())));
      await this.router.navigateByUrl(target);
    } catch (err) {
      this.error.set(this.t(err instanceof HttpErrorResponse && err.status === 429 ? 'auth.tooMany' : err instanceof HttpErrorResponse && err.status < 500 && err.status > 0 ? 'auth.invalid' : 'auth.network'));
    } finally { this.busy.set(false); }
  }
}
