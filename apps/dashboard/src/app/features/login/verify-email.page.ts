import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, type OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ProductAuthApi } from '../../core/api-product';
import { isEmail } from '../../core/email';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

/** Target of the confirmation e-mail: POST /auth/verify-email confirms the address (no session), then points to the sign-in page; otherwise offers a new link. */
@Component({
  selector: 'st-verify-email-page',
  imports: [AuthCard, Button, Input, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('verify.title')">
      @switch (state()) {
        @case ('checking') { <p class="muted" role="status">{{ t('verify.checking') }}</p> }
        @case ('ok') {
          <p role="status">{{ t('verify.ok') }}</p>
          <a st-button variant="primary" routerLink="/login">{{ t('verify.signin') }}</a>
        }
        @case ('error') {
          <p role="alert">{{ t(network() ? 'auth.network' : 'verify.invalid') }}</p>
          @if (sent()) { <p class="muted small" role="status">{{ t('verify.sent') }}</p> }
          @else if (!network()) {
            <form class="stack" (submit)="resend($event)" novalidate>
              <st-input [label]="t('auth.email')" type="email" autocomplete="username" [required]="true" [(value)]="email" [error]="mailError()" />
              <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('verify.resend') }}</button>
            </form>
          } @else { <button st-button type="button" (click)="verify()">{{ t('verify.retry') }}</button> }
          <a st-button variant="ghost" routerLink="/login">{{ t('verify.back') }}</a>
        }
      }
    </st-auth-card>
  `,
})
export class VerifyEmailPage implements OnInit {
  /** `?token=` query param (bound by withComponentInputBinding). */
  readonly token = input<string>();
  private readonly api = inject(ProductAuthApi);
  protected readonly t = inject(I18n).t;
  protected readonly state = signal<'checking' | 'ok' | 'error'>('checking');
  protected readonly network = signal(false);
  protected readonly email = signal('');
  protected readonly mailError = signal('');
  protected readonly busy = signal(false);
  protected readonly sent = signal(false);

  ngOnInit(): void { void this.verify(); }

  protected async verify(): Promise<void> {
    this.state.set('checking'); this.network.set(false);
    const token = this.token();
    if (!token) { this.state.set('error'); return; }
    try {
      await firstValueFrom(this.api.verifyEmail(token));
      this.state.set('ok');
    } catch (e) {
      this.network.set(!(e instanceof HttpErrorResponse) || e.status === 0 || e.status >= 500);
      this.state.set('error');
    }
  }

  protected async resend(ev: Event): Promise<void> {
    ev.preventDefault();
    const mail = this.email().trim();
    if (!isEmail(mail)) { this.mailError.set(this.t(mail ? 'org.emailInvalid' : 'auth.required')); return; }
    this.mailError.set(''); this.busy.set(true);
    // Same answer whatever the account state (the server does not reveal which addresses exist).
    try { await firstValueFrom(this.api.resendVerification(mail)); this.sent.set(true); }
    catch (e) { this.mailError.set(this.t(e instanceof HttpErrorResponse && e.status === 429 ? 'auth.tooMany' : e instanceof HttpErrorResponse && e.status === 400 ? 'org.emailInvalid' : 'auth.network')); }
    finally { this.busy.set(false); }
  }
}
