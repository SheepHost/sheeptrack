import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, PendingLogin } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { forwardTarget } from './login.forward';

/** Only same-origin absolute paths are valid post-login targets (prevents open redirects). */
export const safeRedirect = (r: string | undefined): string => (r && r.startsWith('/') && !r.startsWith('//') ? r : '/');

/** Maps an auth error to an i18n key. */
export const authErrorKey = (err: unknown): string =>
  !(err instanceof HttpErrorResponse) || err.status === 0 || err.status >= 500 ? 'auth.network'
    : err.status === 429 ? 'auth.tooMany' : err.status === 409 ? 'auth.exists' : err.status === 403 ? 'auth.closed' : 'auth.invalid';

@Component({
  selector: 'st-login-page',
  imports: [AuthCard, Input, Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="signup() ? t('auth.signup.title') : t('auth.login.title')">
      <form class="stack" (submit)="submit($event)" novalidate>
        @if (signup()) {
          <st-input [label]="t('auth.name')" autocomplete="name" [(value)]="name" />
          <st-input [label]="t('auth.org')" [(value)]="orgName" />
        }
        <st-input [label]="t('auth.email')" type="email" autocomplete="username" [required]="true" [(value)]="email" />
        <st-input [label]="t('auth.password')" type="password" [autocomplete]="signup() ? 'new-password' : 'current-password'" [required]="true" [(value)]="password" [error]="error()" />
        @if (signup()) { <p class="muted small">{{ t('auth.passwordHint') }}</p> }
        <button st-button variant="primary" type="submit" [loading]="busy()">{{ signup() ? t('auth.signup.submit') : t('auth.login.submit') }}</button>
      </form>
      @if (!signup()) { <a st-button [href]="oidc" class="wide">{{ t('auth.oidc') }}</a> }
      @if (signupAllowed()) {
        <button st-button variant="ghost" type="button" (click)="signup.set(!signup()); error.set('')">{{ signup() ? t('auth.haveAccount') : t('auth.noAccount') }}</button>
      }
    </st-auth-card>
  `,
  styles: `.wide { width: 100%; }`,
})
export class LoginPage {
  /** `?redirect=` query param, bound by withComponentInputBinding. */
  readonly redirect = input<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly pending = inject(PendingLogin);
  protected readonly t = inject(I18n).t;
  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly name = signal('');
  protected readonly orgName = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly signup = signal(false);
  protected readonly signupAllowed = signal(false);
  protected readonly oidc = this.api.oidcUrl();

  ngOnInit(): void {
    const f = forwardTarget(this.redirect());
    if (f) void this.router.navigate(f.path, { queryParams: f.queryParams, replaceUrl: true });
  }

  constructor() { firstValueFrom(this.api.config()).then((c) => this.signupAllowed.set(c.signupAllowed), () => undefined); }

  protected async submit(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    this.error.set('');
    if (!this.email() || !this.password()) { this.error.set(this.t('auth.required')); return; }
    if (this.signup() && this.password().length < 10) { this.error.set(this.t('auth.passwordHint')); return; }
    this.busy.set(true);
    const target = safeRedirect(this.redirect());
    try {
      const me = await firstValueFrom(this.signup()
        ? this.api.signup({ email: this.email(), password: this.password(), name: this.name() || undefined, organizationName: this.orgName() || undefined })
        : this.api.login(this.email(), this.password()));
      this.auth.setMe(me);
      await this.router.navigateByUrl(this.signup() ? '/projects' : target);
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 401 && err.error?.totpRequired) {
        this.pending.creds = { email: this.email(), password: this.password() };
        await this.router.navigate(['/2fa'], { queryParams: { redirect: target } });
        return;
      }
      this.error.set(this.t(authErrorKey(err)));
    } finally { this.busy.set(false); }
  }
}
