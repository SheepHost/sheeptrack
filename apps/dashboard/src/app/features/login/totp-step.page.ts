import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ProductAuthApi } from '../../core/api-product';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { safeRedirect } from '../../core/redirect';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { cleanSecondFactor, isSecondFactor } from './second-factor';

/** Second factor after an OIDC login (the server redirects here): the pending login lives in a short-lived httpOnly cookie. */
@Component({
  selector: 'st-totp-step-page',
  imports: [AuthCard, Button, Input, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('auth.2fa.title')">
      <form class="stack" (submit)="submit($event)" novalidate>
        <p class="muted small">{{ t('totp.hint') }}</p>
        <st-input [label]="t('auth.2fa.code')" autocomplete="one-time-code" [required]="true" [(value)]="code" [error]="error()" />
        <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('auth.2fa.submit') }}</button>
        @if (expired()) { <a st-button routerLink="/login" [queryParams]="redirect() ? { redirect: redirect() } : {}">{{ t('totp.again') }}</a> }
      </form>
    </st-auth-card>
  `,
})
export class TotpStepPage {
  /** `?redirect=`: page to open once signed in. */
  readonly redirect = input<string>();
  private readonly api = inject(ProductAuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  protected readonly t = inject(I18n).t;
  protected readonly code = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly expired = signal(false);

  protected async submit(ev: Event): Promise<void> {
    ev.preventDefault();
    if (this.busy()) return;
    const code = cleanSecondFactor(this.code());
    if (!isSecondFactor(code)) { this.error.set(this.t('auth.2fa.format')); return; }
    this.error.set(''); this.busy.set(true);
    try {
      this.auth.setMe(await firstValueFrom(this.api.oidcTotp(code)));
      await this.router.navigateByUrl(safeRedirect(this.redirect()));
    } catch (e) {
      // 403 covers both a wrong code and an expired pending login (5 min): offer a fresh sign-in after the error.
      const bad = e instanceof HttpErrorResponse && e.status === 403;
      this.error.set(this.t(bad ? 'auth.2fa.invalid' : e instanceof HttpErrorResponse && e.status === 429 ? 'auth.tooMany' : 'auth.network'));
      this.expired.set(bad);
    } finally { this.busy.set(false); }
  }
}
