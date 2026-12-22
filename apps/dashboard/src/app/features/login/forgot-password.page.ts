import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, type OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { ProductAuthApi } from '../../core/api-product';
import { isEmail } from '../../core/email';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

/** Asks for a reset link. Same answer whatever the address: the server does not reveal which accounts exist. */
@Component({
  selector: 'st-forgot-password-page',
  imports: [AuthCard, Button, Input, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('reset.request.title')">
      @if (noMail()) {
        <p role="status">{{ t('reset.request.noMail') }}</p>
      } @else if (sent()) {
        <p role="status">{{ t('reset.request.sent') }}</p>
      } @else {
        <form class="stack" (submit)="submit($event)" novalidate>
          <p class="muted small">{{ t('reset.request.hint') }}</p>
          <st-input [label]="t('auth.email')" type="email" autocomplete="username" [required]="true" [(value)]="mail" [error]="error()" />
          <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('reset.request.submit') }}</button>
        </form>
      }
      <a st-button variant="ghost" routerLink="/login">{{ t('verify.back') }}</a>
    </st-auth-card>
  `,
})
export class ForgotPasswordPage implements OnInit {
  /** `?email=` prefilled from the login form. */
  readonly email = input<string>();
  private readonly api = inject(ProductAuthApi);
  protected readonly t = inject(I18n).t;
  protected readonly mail = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);
  /** The instance has no mail server: no link can be sent, whatever the address. */
  protected readonly noMail = signal(false);

  constructor() { firstValueFrom(inject(AuthApi).config()).then((c) => this.noMail.set(c.mailConfigured === false), () => undefined); }

  ngOnInit(): void { const v: unknown = this.email(); this.mail.set(typeof v === 'string' ? v : ''); } // a repeated ?email= arrives as an array

  protected async submit(ev: Event): Promise<void> {
    ev.preventDefault();
    if (this.busy()) return;
    const mail = this.mail().trim();
    if (!isEmail(mail)) { this.error.set(this.t(mail ? 'org.emailInvalid' : 'auth.required')); return; }
    this.error.set(''); this.busy.set(true);
    try { await firstValueFrom(this.api.forgotPassword(mail)); this.sent.set(true); }
    catch (e) {
      if (e instanceof HttpErrorResponse && e.status === 429) this.error.set(this.t('auth.tooMany'));
      else if (!(e instanceof HttpErrorResponse) || e.status === 0 || e.status >= 500) this.error.set(this.t('auth.network'));
      else if (e.status === 400) this.error.set(this.t('org.emailInvalid'));
      else this.sent.set(true);
    } finally { this.busy.set(false); }
  }
}
