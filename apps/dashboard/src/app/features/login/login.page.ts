import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, PendingLogin } from '../../core/api';
import { ProductAuthApi } from '../../core/api-product';
import { needsVerification } from '../../core/models';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { isEmail } from '../../core/email';
import { safeRedirect } from '../../core/redirect';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { GoogleButton } from '../../ui/google-button';
import { Input } from '../../ui/input';

/** Maps an auth error to an i18n key. */
export const authErrorKey = (err: unknown): string =>
  !(err instanceof HttpErrorResponse) || err.status === 0 || err.status >= 500 ? 'auth.network'
    : err.status === 429 ? 'auth.tooMany' : err.status === 409 ? 'auth.exists' : err.status === 403 ? (err.error?.ssoRequired ? 'auth.ssoRequired' : 'auth.closed') : 'auth.invalid';

const NAME_MAX = 100;

/** Codes of `?sso=` (OidcRefusalCode on the server) to their sentence; an unknown code shows nothing. */
export const SSO_NOTICES: Record<string, string> = {
  seats_exhausted: 'auth.ssoSeatsExhausted', too_many: 'auth.tooMany',
  ...Object.fromEntries(['expired', 'cancelled', 'failed', 'unavailable', 'account_exists', 'no_account', 'email_unverified', 'required', 'no_org_sso', 'unverified_domain', 'already_linked'].map((c) => [c, `auth.sso.${c}`])),
};
/** The codes whose sentence names Google when the server adds `provider=google`. It never does for an organization's own SSO, which shares the codes. */
export const GOOGLE_NOTICES: Record<string, string> = Object.fromEntries(
  ['expired', 'cancelled', 'failed', 'unavailable', 'account_exists', 'no_account', 'email_unverified', 'email_not_hosted', 'already_linked'].map((c) => [c, `auth.google.${c}`]));

/** i18n key for `?sso=<code>&provider=<provider>`, '' when there is nothing to say. */
export const ssoNoticeKey = (code = '', provider = ''): string => (provider === 'google' ? GOOGLE_NOTICES[code] : undefined) ?? SSO_NOTICES[code] ?? '';

/** A sign-up the server refused as invalid (400): which field, and why. */
export function signupRefusal(err: HttpErrorResponse): FieldErrors {
  const m = (err.error as { message?: string | string[] } | null)?.message;
  if (typeof m === 'string') return { email: 'auth.emailRefused' }; // the only one-sentence refusal: a disposable address
  return m?.some((x) => x.startsWith('password')) ? { password: 'auth.passwordHint' } : { email: 'org.emailInvalid' };
}

export interface FieldErrors { name?: string; org?: string; email?: string; password?: string }

@Component({
  selector: 'st-login-page',
  imports: [AuthCard, Input, Button, GoogleButton, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="verify() ? t('verify.pending.title') : signup() ? t('auth.signup.title') : t('auth.login.title')">
      @if (verify(); as mail) {
        <div class="stack">
          <p role="status">{{ t(noMail() ? 'verify.noMail' : 'verify.pending', { email: mail }) }}</p>
          @if (noMail()) {} @else if (resent()) { <p class="muted small" role="status">{{ t('verify.sent') }}</p> }
          @else { <button st-button type="button" [loading]="busy()" (click)="resend(mail)">{{ t('verify.resend') }}</button> }
          @if (errors().password; as message) { <p class="err small" role="alert">{{ message }}</p> }
          <button st-button variant="ghost" type="button" (click)="verify.set(null); resent.set(false); signup.set(false); fail({})">{{ t('verify.back') }}</button>
        </div>
      } @else {
      @if (signupClosed()) { <p class="notice small" role="status">{{ t('auth.signup.closed') }}</p> }
      @if (expired() && !signup()) { <p class="notice small" role="status">{{ t('auth.expired') }}</p> }
      @if (ssoNotice(); as key) { @if (!signup()) { <p class="notice small" role="alert">{{ t(key) }}</p> } }
      <form class="stack" (submit)="submit($event)" novalidate>
        @if (signup()) {
          <st-input [label]="t('auth.name')" autocomplete="name" [(value)]="name" [error]="errors().name ?? ''" />
          <st-input [label]="t('auth.org')" [(value)]="orgName" [error]="errors().org ?? ''" />
        }
        <st-input [label]="t('auth.email')" type="email" autocomplete="username" [required]="true" [(value)]="email" [error]="errors().email ?? ''" />
        <st-input [label]="t('auth.password')" type="password" [autocomplete]="signup() ? 'new-password' : 'current-password'" [required]="true" [(value)]="password" [error]="errors().password ?? ''" />
        @if (signup()) { @if (errors().password !== t('auth.passwordHint')) { <p class="muted small">{{ t('auth.passwordHint') }}</p> } }
        @else { <a class="forgot small" routerLink="/login/forgot-password" [queryParams]="email() ? { email: email() } : {}">{{ t('auth.forgot') }}</a> }
        <button st-button [variant]="orgSso() ? 'secondary' : 'primary'" type="submit" [loading]="busy()">{{ signup() ? t('auth.signup.submit') : t('auth.login.submit') }}</button>
      </form>
      @if (orgSso()) { <a st-button variant="primary" [href]="orgSsoUrl()" class="wide" data-testid="org-sso" (click)="checkEmail($event)">{{ t('auth.ssoContinue') }}</a> }
      @else {
        @if (google()) { <a st-google-button [href]="oidc()" data-testid="google">{{ t('auth.google') }}</a> }
        @else if (oidcEnabled() && !signup()) { <a st-button [href]="oidc()" class="wide">{{ t('auth.oidc') }}</a> }
        @if (orgSsoEnabled() && !signup()) { <a st-button [href]="orgSsoUrl()" class="wide" data-testid="org-sso" (click)="checkEmail($event)">{{ t(oidcEnabled() ? 'auth.ssoOrg' : 'auth.oidc') }}</a> }
      }
      @if (signupAllowed()) {
        <button st-button variant="ghost" type="button" (click)="signup.set(!signup()); fail({})">{{ signup() ? t('auth.haveAccount') : t('auth.noAccount') }}</button>
      }
      }
    </st-auth-card>
  `,
  styles: `.notice { margin: 0; padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); } .wide { width: 100%; white-space: normal; text-align: center; } .err { color: var(--danger-text); } .forgot { justify-self: end; }
    /* touch: the only way back into an account gets a full 44px target */
    @media (pointer: coarse) { .forgot { display: inline-flex; align-items: center; min-height: var(--hit); } }`,
})
export class LoginPage {
  /** `?redirect=` query param, bound by withComponentInputBinding. */
  readonly redirect = input<string>();
  /** `?expired=1`: the session ended while the app was open (a 401 on an API call), so say why the login form is back. */
  readonly expired = input<string | number>();
  /** `?create=1` (the /signup link): open on the account form, or say that this instance takes no new account. */
  readonly create = input<string | number>();
  /** `?sso=<code>`: why a sign-in through an identity provider stopped (see SSO_NOTICES). */
  readonly sso = input<string>();
  /** `?provider=google`: the provider that sign-in went through, when it is named in the message. */
  readonly provider = input<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly productApi = inject(ProductAuthApi);
  private readonly pending = inject(PendingLogin);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly email = signal('');
  protected readonly password = signal('');
  protected readonly name = signal('');
  protected readonly orgName = signal('');
  /** One message per field; `password` also holds what concerns the whole form (wrong credentials, network). */
  protected readonly errors = signal<FieldErrors>({});
  protected readonly busy = signal(false);
  protected readonly signup = signal(false);
  protected readonly signupAllowed = signal(false);
  protected readonly signupClosed = signal(false);
  protected readonly oidcEnabled = signal(false);
  /** The instance provider is Google: its button is on both forms (the first sign-in creates the account), under its own name. */
  protected readonly google = signal(false);
  /** At least one organization signs its members in through its own provider: the way in is always on the page, for the typed address. */
  protected readonly orgSsoEnabled = signal(false);
  /** E-mail address waiting for its confirmation link (sign-up with verification, or login of an unverified account). */
  protected readonly verify = signal<string | null>(null);
  protected readonly resent = signal(false);
  /** The instance has no mail server: do not say that something was sent. */
  protected readonly noMail = signal(false);
  private readonly ssoAsked = signal(false);
  protected readonly target = computed(() => safeRedirect(this.redirect()));
  protected readonly ssoNotice = computed(() => (this.ssoAsked() ? '' : ssoNoticeKey(this.sso(), this.provider())));
  /** The organization of this address signs in through its own provider: that is another door than the instance's SSO button. */
  protected readonly orgSso = computed(() => this.ssoAsked() || this.sso() === 'required' || this.sso() === 'no_org_sso');
  protected readonly oidc = computed(() => this.api.oidcUrl(this.target()));
  protected readonly orgSsoUrl = computed(() => this.api.ssoUrl(this.email().trim(), this.target()));

  constructor() {
    firstValueFrom(this.api.config()).then((c) => { this.signupAllowed.set(c.signupAllowed); if (this.create()) { this.signup.set(c.signupAllowed); this.signupClosed.set(!c.signupAllowed); } this.oidcEnabled.set(c.oidcEnabled); this.google.set(c.oidcEnabled && c.oidcProvider === 'google'); this.orgSsoEnabled.set(!!c.orgSsoEnabled); this.noMail.set(c.mailConfigured === false); }, () => undefined);
  }

  /** Shows these messages (i18n keys) and clears the others. */
  protected fail(keys: FieldErrors): void {
    this.errors.set(Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, this.t(v)])));
  }

  private invalidFields(): FieldErrors {
    const out: FieldErrors = {}, email = this.email().trim();
    if (!email) out.email = 'auth.required'; else if (this.signup() && !isEmail(email)) out.email = 'org.emailInvalid';
    if (!this.password()) out.password = 'auth.required';
    if (!this.signup()) return out;
    if (this.password() && this.password().length < 10) out.password = 'auth.passwordHint';
    if (this.name().length > NAME_MAX) out.name = 'auth.nameTooLong';
    if (this.orgName().length > NAME_MAX) out.org = 'auth.nameTooLong';
    return out;
  }

  protected checkEmail(e: Event): void {
    if (isEmail(this.email().trim())) return;
    e.preventDefault();
    this.fail({ email: this.email().trim() ? 'org.emailInvalid' : 'auth.ssoEmailFirst' });
  }

  protected async submit(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    this.ssoAsked.set(false);
    const invalid = this.invalidFields();
    this.fail(invalid);
    if (Object.keys(invalid).length) return;
    this.busy.set(true);
    const email = this.email().trim(), signup = this.signup();
    try {
      const me = await firstValueFrom(signup
        ? this.api.signup({ email, password: this.password(), name: this.name() || undefined, organizationName: this.orgName() || undefined, language: this.i18n.lang() })
        : this.api.login(email, this.password()));
      // With e-mail verification the account exists but there is no session yet: wait for the link instead of navigating.
      if (needsVerification(me)) { this.verify.set(me.email); return; }
      this.auth.setMe(me);
      await this.router.navigateByUrl(signup ? '/projects' : this.target());
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 403 && err.error?.emailNotVerified) { this.verify.set(email); return; }
      if (err instanceof HttpErrorResponse && err.status === 401 && err.error?.totpRequired) {
        this.pending.creds = { email, password: this.password() };
        await this.router.navigate(['/2fa'], { queryParams: { redirect: this.target() } });
        return;
      }
      if (err instanceof HttpErrorResponse && err.status === 403 && err.error?.ssoRequired) this.ssoAsked.set(true);
      this.fail(signup && err instanceof HttpErrorResponse && err.status === 400 ? signupRefusal(err) : { password: authErrorKey(err) });
    } finally { this.busy.set(false); }
  }

  protected async resend(email: string): Promise<void> {
    if (this.busy()) return; // a "loading" st-button still takes Enter: repeated presses would send several mails
    this.busy.set(true); this.fail({});
    // Same answer whatever the account state (the server does not reveal which addresses exist).
    try { await firstValueFrom(this.productApi.resendVerification(email)); this.resent.set(true); }
    catch (e) { this.fail({ password: e instanceof HttpErrorResponse && e.status === 429 ? 'auth.tooMany' : 'auth.network' }); }
    finally { this.busy.set(false); }
  }
}
