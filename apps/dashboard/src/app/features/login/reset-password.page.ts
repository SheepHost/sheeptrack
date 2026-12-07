import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, type OnInit, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { ProductAuthApi } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

/** Target of the reset e-mail. Opens no session: the user then logs in normally (second factor included). */
@Component({
  selector: 'st-reset-password-page',
  imports: [AuthCard, Button, Input, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('reset.title')">
      @switch (state()) {
        @case ('done') {
          <p role="status">{{ t('reset.ok') }}</p>
          <a st-button variant="primary" routerLink="/login">{{ t('reset.login') }}</a>
        }
        @case ('invalid') {
          <p role="alert">{{ t('reset.invalid') }}</p>
          <a st-button variant="primary" routerLink="/login/forgot-password">{{ t('reset.again') }}</a>
          <a st-button variant="ghost" routerLink="/login">{{ t('verify.back') }}</a>
        }
        @default {
          <form class="stack" (submit)="submit($event)" novalidate>
            <st-input [label]="t('reset.password')" type="password" autocomplete="new-password" [required]="true" [(value)]="password" />
            <st-input [label]="t('reset.confirm')" type="password" autocomplete="new-password" [required]="true" [(value)]="confirm" [error]="error()" />
            <p class="muted small">{{ t('auth.passwordHint') }}</p>
            <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('reset.submit') }}</button>
          </form>
        }
      }
    </st-auth-card>
  `,
})
export class ResetPasswordPage implements OnInit {
  /** `?token=` query param (bound by withComponentInputBinding). */
  readonly token = input<string>();
  private readonly api = inject(ProductAuthApi);
  protected readonly t = inject(I18n).t;
  protected readonly password = signal('');
  protected readonly confirm = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly state = signal<'form' | 'done' | 'invalid'>('form');

  ngOnInit(): void { if (!this.token()) this.state.set('invalid'); }

  protected async submit(ev: Event): Promise<void> {
    ev.preventDefault();
    if (this.busy()) return;
    if (this.password().length < 10 || this.password().length > 256) { this.error.set(this.t('auth.passwordHint')); return; }
    if (this.password() !== this.confirm()) { this.error.set(this.t('reset.mismatch')); return; }
    this.error.set(''); this.busy.set(true);
    try { await firstValueFrom(this.api.resetPassword(this.token()!, this.password())); this.state.set('done'); }
    catch (e) {
      if (e instanceof HttpErrorResponse && e.status === 404) this.state.set('invalid');
      else if (e instanceof HttpErrorResponse && e.status === 400) this.error.set(this.t('auth.passwordHint'));
      else this.error.set(this.t(e instanceof HttpErrorResponse && e.status === 429 ? 'auth.tooMany' : 'auth.network'));
    } finally { this.busy.set(false); }
  }
}
