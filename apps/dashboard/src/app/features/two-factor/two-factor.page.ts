import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, PendingLogin } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { safeRedirect } from '../../core/redirect';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { authErrorKey } from '../login/login.page';
import { cleanSecondFactor, isSecondFactor } from '../login/second-factor';

@Component({
  selector: 'st-two-factor-page',
  imports: [AuthCard, Input, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('auth.2fa.title')">
      <form class="stack" (submit)="submit($event)" novalidate>
        <p class="muted small">{{ t('auth.2fa.hint') }}</p>
        <st-input [label]="t('auth.2fa.code')" autocomplete="one-time-code" [required]="true" [(value)]="code" [error]="error()" />
        <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('auth.2fa.submit') }}</button>
      </form>
    </st-auth-card>
  `,
})
export class TwoFactorPage {
  readonly redirect = input<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly pending = inject(PendingLogin);
  // The password typed on the login page must not stay in memory for the rest of the session when the user leaves without finishing.
  private readonly clearCreds = inject(DestroyRef).onDestroy(() => { this.pending.creds = null; });
  protected readonly t = inject(I18n).t;
  protected readonly code = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  constructor() { if (!this.pending.creds) void this.router.navigate(['/login']); }

  protected async submit(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const code = cleanSecondFactor(this.code());
    if (!isSecondFactor(code)) { this.error.set(this.t('auth.2fa.format')); return; }
    this.error.set(''); this.busy.set(true);
    try {
      const c = this.pending.creds;
      if (!c) { await this.router.navigate(['/login']); return; }
      this.auth.setMe(await firstValueFrom(this.api.login(c.email, c.password, code)));
      this.pending.creds = null;
      await this.router.navigateByUrl(safeRedirect(this.redirect()));
    } catch (err) {
      this.error.set(this.t(err instanceof HttpErrorResponse && err.status === 401 ? 'auth.2fa.invalid' : authErrorKey(err)));
    } finally { this.busy.set(false); }
  }
}
