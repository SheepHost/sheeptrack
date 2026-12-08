import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';

/** i18n key of a refused acceptance: unknown link, weak password, no seat left (402), SSO required (403 with the flag), another e-mail (other 403), else network. */
export function invitationErrorKey(err: unknown): string {
  const s = err instanceof HttpErrorResponse ? err.status : 0;
  const body = err instanceof HttpErrorResponse ? err.error : null;
  if (s === 402 && body?.error === 'seats_exhausted') return 'invitation.seatsExhausted';
  if (s === 403 && body?.ssoRequired) return 'invitation.ssoRequired';
  return s === 404 ? 'invitation.invalid' : s === 400 ? 'auth.passwordHint' : s === 403 ? 'invitation.otherEmail' : 'auth.network';
}

/** Single-use invitation token (FR-ORG-08). Signed in with the invited e-mail: joins; no account yet: choose a password. */
@Component({
  selector: 'st-invitation-page',
  imports: [AuthCard, Input, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('invitation.title')">
      <form class="stack" (submit)="accept($event)" novalidate>
        <p class="muted small">{{ t('invitation.hint') }}</p>
        <st-input [label]="t('auth.name')" autocomplete="name" [(value)]="name" />
        <st-input [label]="t('auth.password')" type="password" autocomplete="new-password" [(value)]="password" [error]="error()" />
        <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('invitation.accept') }}</button>
      </form>
    </st-auth-card>
  `,
})
export class InvitationPage {
  /** Route param `:token`. */
  readonly token = input.required<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  protected readonly t = inject(I18n).t;
  protected readonly name = signal('');
  protected readonly password = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);

  protected async accept(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    this.error.set(''); this.busy.set(true);
    try {
      const me = await firstValueFrom(this.api.acceptInvitation({ token: this.token(), password: this.password() || undefined, name: this.name() || undefined }));
      this.auth.setMe(me);
      await this.router.navigateByUrl('/');
    } catch (err) {
      const s = err instanceof HttpErrorResponse ? err.status : 0;
      if (s === 401) { await this.router.navigate(['/login'], { queryParams: { redirect: `/invitation/${this.token()}` } }); return; } // account exists: sign in first
      this.error.set(this.t(invitationErrorKey(err)));
    } finally { this.busy.set(false); }
  }
}
