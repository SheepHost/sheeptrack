import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi, InvitationInfo } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { AuthCard } from '../../shell/auth-card';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Toasts } from '../../ui/toast';

/** i18n key of a refused acceptance: unknown link, weak password, no seat left (402), SSO required (403 with the flag), another e-mail (other 403), account to sign in to (401), else network. */
export function invitationErrorKey(err: unknown): string {
  const s = err instanceof HttpErrorResponse ? err.status : 0;
  const body = err instanceof HttpErrorResponse ? err.error : null;
  if (s === 402 && body?.error === 'seats_exhausted') return 'invitation.seatsExhausted';
  if (s === 403 && body?.ssoRequired) return 'invitation.ssoRequired';
  return s === 404 ? 'invitation.invalid' : s === 400 ? 'auth.passwordHint' : s === 403 ? 'invitation.otherEmail' : s === 401 ? 'invitation.signInFirst' : s === 429 ? 'auth.tooMany' : 'auth.network';
}

/**
 * Single-use invitation token (FR-ORG-08). Says which organization invites whom before anything is typed. Signed in with the invited e-mail:
 * joins in one click; signed in with another one: offers to sign out; signed out: create the account, or sign in and come back here.
 */
@Component({
  selector: 'st-invitation-page',
  imports: [AuthCard, Input, Button, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-auth-card [title]="t('invitation.title')">
      @if (info(); as i) {
        @if (i.state !== 'open') {
          <p role="status">{{ t('invitation.' + i.state, { org: i.organization }) }}</p>
          <a st-button variant="primary" routerLink="/">{{ t('invitation.open') }}</a>
        } @else {
          <p class="to">{{ t('invitation.to', { org: i.organization, email: i.email }) }}</p>
          @if (me(); as email) {
            @if (email === i.email) {
              <p class="muted small">{{ t('invitation.signedIn') }}</p>
              @if (error()) { <p class="err small" role="alert">{{ t(error()) }}</p> }
              <button st-button variant="primary" type="button" [loading]="busy()" (click)="accept($event)">{{ t('invitation.accept') }}</button>
            } @else {
              <p role="status">{{ t('invitation.otherAccount', { email }) }}</p>
              <button st-button variant="primary" type="button" [loading]="busy()" (click)="signOut()">{{ t('auth.logout') }}</button>
            }
          } @else if (sso()) {
            <p role="alert">{{ t('invitation.ssoRequired') }}</p>
            <a st-button variant="primary" [href]="sso()" data-testid="org-sso">{{ t('auth.ssoContinue') }}</a>
          } @else if (signInFirst()) {
            <p role="alert">{{ t('invitation.signInFirst') }}</p>
            <a st-button variant="primary" routerLink="/login" [queryParams]="back()">{{ t('auth.login.submit') }}</a>
          } @else {
            <form class="stack" (submit)="accept($event)" novalidate>
              <p class="muted small">{{ t('invitation.hint') }}</p>
              <st-input [label]="t('auth.name')" autocomplete="name" [(value)]="name" [error]="nameError()" />
              <st-input [label]="t('auth.password')" type="password" autocomplete="new-password" [required]="true" [(value)]="password" [error]="error() ? t(error()) : ''" />
              @if (error() !== 'auth.passwordHint') { <p class="muted small">{{ t('auth.passwordHint') }}</p> }
              <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('invitation.accept') }}</button>
            </form>
            <a st-button variant="ghost" routerLink="/login" [queryParams]="back()">{{ t('invitation.haveAccount') }}</a>
          }
        }
      } @else if (loadError()) {
        <p role="alert">{{ t(loadError()) }}</p>
        @if (loadError() === 'invitation.invalid') { <a st-button routerLink="/">{{ t('invitation.open') }}</a> }
        @else { <button st-button type="button" (click)="load()">{{ t('verify.retry') }}</button> }
      } @else { <p class="muted" role="status">{{ t('verify.checking') }}</p> }
    </st-auth-card>
  `,
  styles: `.to { overflow-wrap: anywhere; } p { margin: 0; } .err { color: var(--danger-text); }`,
})
export class InvitationPage {
  /** Route param `:token`. */
  readonly token = input.required<string>();
  private readonly api = inject(AuthApi);
  private readonly auth = inject(Auth);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly info = signal<InvitationInfo | null>(null);
  protected readonly loadError = signal('');
  protected readonly me = computed(() => this.auth.user()?.email);
  protected readonly name = signal('');
  protected readonly nameError = signal('');
  protected readonly password = signal('');
  /** i18n key. */
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly signInFirst = signal(false);
  /** Address of the organization's SSO, once the server said this e-mail must use it. */
  protected readonly sso = signal('');
  private readonly path = computed(() => `/invitation/${encodeURIComponent(this.token())}`);
  protected readonly back = computed(() => ({ redirect: this.path() }));

  constructor() { effect(() => { this.token(); untracked(() => void this.load()); }); }

  protected async load(): Promise<void> {
    const token = this.token();
    this.info.set(null); this.loadError.set('');
    try {
      const [info] = await Promise.all([firstValueFrom(this.api.invitation(token)), this.auth.ensure()]);
      if (token === this.token()) this.info.set(info);
    } catch (e) { if (token === this.token()) this.loadError.set(invitationErrorKey(e)); }
  }

  protected async signOut(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    // Not Auth.logout(): it opens the login page, and the person came to answer the invitation.
    try { await firstValueFrom(this.api.logout()); this.auth.setMe(null); } catch { this.toasts.show(this.t('auth.network'), 'error'); } finally { this.busy.set(false); }
  }

  protected async accept(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    this.error.set(''); this.nameError.set('');
    if (!this.me()) {
      if (this.name().length > 100) { this.nameError.set(this.t('auth.nameTooLong')); return; }
      if (this.password().length < 10) { this.error.set('auth.passwordHint'); return; }
    }
    this.busy.set(true);
    try {
      const me = await firstValueFrom(this.api.acceptInvitation({ token: this.token(), language: this.i18n.lang(), ...(this.me() ? {} : { password: this.password(), name: this.name() || undefined }) }));
      this.auth.setMe(me);
      this.toasts.show(this.t('invitation.joined', { org: this.info()?.organization ?? '' }), 'success');
      await this.router.navigate(['/overview'], { queryParams: me.currentOrganizationId ? { org: me.currentOrganizationId } : {} });
    } catch (err) {
      const key = invitationErrorKey(err);
      if (key === 'invitation.signInFirst') { this.auth.setMe(null); this.signInFirst.set(true); }
      else if (key === 'invitation.ssoRequired') this.sso.set(this.api.ssoUrl(this.info()?.email ?? '', this.path()));
      else if (key === 'invitation.invalid') { this.info.set(null); this.loadError.set(key); }
      else this.error.set(key);
    } finally { this.busy.set(false); }
  }
}
