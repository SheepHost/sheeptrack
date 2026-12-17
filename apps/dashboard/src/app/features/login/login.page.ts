import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, input, type OnInit, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, PendingLogin } from '../../core/api';
import { ProductAuthApi } from '../../core/api-product';
import { needsVerification } from '../../core/models';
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
    : err.status === 429 ? 'auth.tooMany' : err.status === 409 ? 'auth.exists' : err.status === 403 ? (err.error?.ssoRequired ? 'auth.ssoRequired' : 'auth.closed') : 'auth.invalid';

@Component({
  selector: 'st-login-page',
  imports: [AuthCard, Input, Button, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="verify() ? t('verify.pending.title') : signup() ? t('auth.signup.title') : t('auth.login.title')">
      @if (verify(); as mail) {
        <div class="stack">
          <p role="status">{{ t('verify.pending', { email: mail }) }}</p>
          @if (resent()) { <p class="muted small" role="status">{{ t('verify.sent') }}</p> }
          @else { <button st-button type="button" [loading]="busy()" (click)="resend(mail)">{{ t('verify.resend') }}</button> }
          @if (error()) { <p class="err small" role="alert">{{ error() }}</p> }
          <button st-button variant="ghost" type="button" (click)="verify.set(null); resent.set(false); error.set('')">{{ t('verify.back') }}</button>
        </div>
      } @else {
      @if (expired() && !signup()) { <p class="notice small" role="status">{{ t('auth.expired') }}</p> }
      @if (sso() === 'seats_exhausted' && !signup()) { <p class="notice small" role="alert">{{ t('auth.ssoSeatsExhausted') }}</p> }
      <form class="stack" (submit)="submit($event)" novalidate>
        @if (signup()) {
          <st-input [label]="t('auth.name')" autocomplete="name" [(value)]="name" />
          <st-input [label]="t('auth.org')" [(value)]="orgName" />
        }
        <st-input [label]="t('auth.email')" type="email" autocomplete="username" [required]="true" [(value)]="email" />
        <st-input [label]="t('auth.password')" type="password" [autocomplete]="signup() ? 'new-password' : 'current-password'" [required]="true" [(value)]="password" [error]="error()" />
        @if (signup()) { <p class="muted small">{{ t('auth.passwordHint') }}</p> }
        @else { <a class="forgot small" routerLink="/login/forgot-password" [queryParams]="email() ? { email: email() } : {}">{{ t('auth.forgot') }}</a> }
        <button st-button variant="primary" type="submit" [loading]="busy()">{{ signup() ? t('auth.signup.submit') : t('auth.login.submit') }}</button>
      </form>
      @if (!signup() && oidcEnabled()) { <a st-button [href]="oidc" class="wide">{{ t('auth.oidc') }}</a> }
      @if (signupAllowed()) {
        <button st-button variant="ghost" type="button" (click)="signup.set(!signup()); error.set('')">{{ signup() ? t('auth.haveAccount') : t('auth.noAccount') }}</button>
      }
      }
    </st-auth-card>
  `,
  styles: `.notice { margin: 0; padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); } .wide { width: 100%; } .err { color: var(--danger-text); } .forgot { justify-self: end; }
    /* touch: the only way back into an account gets a full 44px target */
    @media (pointer: coarse) { .forgot { display: inline-flex; align-items: center; min-height: var(--hit); } }`,
})
export class LoginPage implements OnInit {
  /** `?redirect=` query param, bound by withComponentInputBinding. */
  readonly redirect = input<string>();
  /** `?expired=1`: the session ended while the app was open (a 401 on an API call), so say why the login form is back. */
  readonly expired = input<string | number>();
  /** `?sso=seats_exhausted`: the identity provider vouched for the person, but the organization has no paid seat left for them. */
  readonly sso = input<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly productApi = inject(ProductAuthApi);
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
  protected readonly oidcEnabled = signal(false);
  /** E-mail address waiting for its confirmation link (sign-up with verification, or login of an unverified account). */
  protected readonly verify = signal<string | null>(null);
  protected readonly resent = signal(false);
  protected readonly oidc = this.api.oidcUrl();

  ngOnInit(): void {
    const f = forwardTarget(this.redirect());
    if (f) void this.router.navigate(f.path, { queryParams: f.queryParams, replaceUrl: true });
  }

  constructor() { firstValueFrom(this.api.config()).then((c) => { this.signupAllowed.set(c.signupAllowed); this.oidcEnabled.set(c.oidcEnabled); }, () => undefined); }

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
      // With e-mail verification the account exists but there is no session yet: wait for the link instead of navigating.
      if (needsVerification(me)) { this.verify.set(me.email); return; }
      this.auth.setMe(me);
      await this.router.navigateByUrl(this.signup() ? '/projects' : target);
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 403 && err.error?.emailNotVerified) { this.verify.set(this.email()); return; }
      if (err instanceof HttpErrorResponse && err.status === 401 && err.error?.totpRequired) {
        this.pending.creds = { email: this.email(), password: this.password() };
        await this.router.navigate(['/2fa'], { queryParams: { redirect: target } });
        return;
      }
      this.error.set(this.t(authErrorKey(err)));
    } finally { this.busy.set(false); }
  }

  protected async resend(email: string): Promise<void> {
    if (this.busy()) return; // a "loading" st-button still takes Enter: repeated presses would send several mails
    this.busy.set(true); this.error.set('');
    // Same answer whatever the account state (the server does not reveal which addresses exist).
    try { await firstValueFrom(this.productApi.resendVerification(email)); this.resent.set(true); }
    catch (e) { if (e instanceof HttpErrorResponse && e.status === 429) this.error.set(this.t('auth.tooMany')); else this.resent.set(true); }
    finally { this.busy.set(false); }
  }
}
