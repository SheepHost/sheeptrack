import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Toasts } from '../../ui';
import { HelpLink } from '../help/help-link';
import { authErrorKey, ssoNoticeKey } from '../login/login.page';
import { cleanSecondFactor, isSecondFactor } from '../login/second-factor';

/** An organization the user owns alone, as listed by the 409 `last_owner` answer of the account deletion. */
interface BlockingOrg { id: string; name: string; soleMember: boolean; subscriptionActive?: boolean }

/** My account (/account, from the user menu): password, TOTP enrolment (FR-PRJ-05), account deletion, SSO identity. Theme, motion, transparency and language live in the Preferences sheet of the shell. */
@Component({
  selector: 'st-settings-account-page',
  imports: [HelpLink, Badge, Button, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head"><h1>{{ t('account.title') }}</h1><st-help-link view="account" /></div>
      @if (sso() === 'linked') { <p class="notice small" role="status">{{ t(provider() === 'google' ? 'account.googleDone' : 'account.oidcDone') }}</p> }
      @else if (linkError(); as key) { <p class="notice small" role="alert">{{ t(key) }}</p> }
      <section class="card stack">
        <h2>{{ t('account.profile') }}</h2>
        <!-- flex row: Angular drops the plain space between the two spans; the e-mail repeats only when a name is shown -->
        <p class="row tight"><strong>{{ auth.user()?.name || auth.user()?.email }}</strong>@if (auth.user()?.name) {<span class="muted small">{{ auth.user()?.email }}</span>}</p>
      </section>
      <section class="card stack">
        <h2>{{ t('auth.password') }}</h2>
        @if (!hasPassword()) { <p class="muted small" data-testid="no-password">{{ t(googleLinked() ? 'account.password.noneGoogle' : 'account.password.none') }}</p> }
        @else if (!changing()) {
          <p class="muted small">{{ t('account.password.hint') }}</p>
          <div class="row"><button st-button type="button" (click)="openPassword()">{{ t('account.password.change') }}</button></div>
        } @else {
          <form class="stack" (submit)="changePassword($event)" novalidate>
            <!-- tells password managers which account to update -->
            <input type="text" autocomplete="username" hidden readonly [value]="auth.user()?.email ?? ''" />
            <st-input [label]="t('account.password.current')" type="password" autocomplete="current-password" [required]="true" [(value)]="currentPassword" [error]="passwordErrors().current ?? ''" />
            <st-input [label]="t('reset.password')" type="password" autocomplete="new-password" [required]="true" [(value)]="newPassword" [error]="passwordErrors().next ?? ''" />
            <st-input [label]="t('reset.confirm')" type="password" autocomplete="new-password" [required]="true" [(value)]="confirmPassword" [error]="passwordErrors().confirm ?? ''" />
            @if (passwordErrors().next !== t('auth.passwordHint')) { <p class="muted small">{{ t('auth.passwordHint') }}</p> }
            @if (passwordErrors().form; as message) { <p class="err" role="alert">{{ message }}</p> }
            <div class="row">
              <button st-button type="button" (click)="changing.set(false)">{{ t('common.cancel') }}</button>
              <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('reset.submit') }}</button>
            </div>
          </form>
        }
      </section>
      <section class="card stack">
        <div class="row"><h2>{{ t('account.totp') }}</h2>
          <st-badge [tone]="auth.user()?.totpEnabled ? 'success' : 'neutral'">{{ auth.user()?.totpEnabled ? t('account.on') : t('account.off') }}</st-badge></div>
        <p class="muted small">{{ t('account.totpHint') }}</p>
        @if (auth.user()?.totpEnabled) {
          <p class="small">{{ t('account.disableHint') }}</p>
          <h3>{{ t('account.backupTitle') }}</h3>
          @if (backupCodes(); as codes) {
            <p class="small">{{ t('account.backupHint') }}</p>
            <ul class="codes" data-testid="backup-codes">
              @for (c of codes; track c) { <li><code>{{ c }}</code></li> }
            </ul>
            <div class="row">
              <button st-button type="button" (click)="copyCodes(codes)">{{ t('account.backupCopy') }}</button>
              <button st-button type="button" (click)="downloadCodes(codes)">{{ t('account.backupDownload') }}</button>
              <button st-button variant="primary" type="button" (click)="backupCodes.set(null)">{{ t('account.backupDone') }}</button>
            </div>
          } @else {
            <p class="small" data-testid="backup-left">{{ (auth.user()?.backupCodesRemaining ?? 0) > 0 ? t('account.backupLeft', { n: auth.user()?.backupCodesRemaining ?? 0 }) : t('account.backupNone') }}</p>
            @if (!regenerating()) {
              <div class="row"><button st-button type="button" (click)="regenerating.set(true); regenCode.set(''); regenError.set('')">{{ t('account.backupRegenerate') }}</button></div>
            } @else {
              <form class="stack" (submit)="regenerate($event)" novalidate>
                <p class="small">{{ t('account.backupRegenerateHint') }}</p>
                <st-input [label]="t('auth.2fa.code')" inputmode="numeric" autocomplete="one-time-code" [(value)]="regenCode" [error]="regenError()" />
                <div class="row">
                  <button st-button type="button" (click)="regenerating.set(false)">{{ t('common.cancel') }}</button>
                  <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('account.backupRegenerateConfirm') }}</button>
                </div>
              </form>
            }
          }
          @if (!disabling()) {
            <div class="row"><button st-button variant="danger" type="button" (click)="disabling.set(true); code.set(''); error.set('')">{{ t('account.disable') }}</button></div>
          } @else {
            <form class="stack" (submit)="disable($event)" novalidate>
              <p class="small">{{ t('account.disableCode') }}</p>
              <st-input [label]="t('auth.2fa.code')" autocomplete="one-time-code" [(value)]="code" [error]="error()" />
              <div class="row">
                <button st-button type="button" (click)="disabling.set(false)">{{ t('common.cancel') }}</button>
                <button st-button variant="danger" type="submit" [loading]="busy()">{{ t('account.disableConfirm') }}</button>
              </div>
            </form>
          }
        } @else if (!enrol()) {
          <div class="row"><button st-button variant="primary" type="button" [loading]="busy()" (click)="start()">{{ t('account.enable') }}</button></div>
        } @else {
          <form class="stack" (submit)="verify($event)" novalidate>
            <p class="small">{{ t('account.scan') }}</p>
            @if (qr()) { <img class="qr" [src]="qr()" [alt]="t('account.qrAlt')" width="192" height="192" /> }
            <p class="small">{{ t('account.manual') }} <code class="secret">{{ enrol()!.secret }}</code></p>
            <st-input [label]="t('auth.2fa.code')" inputmode="numeric" autocomplete="one-time-code" [(value)]="code" [error]="error()" />
            <div class="row">
              <button st-button type="button" (click)="enrol.set(null)">{{ t('common.cancel') }}</button>
              <button st-button variant="primary" type="submit" [loading]="busy()">{{ t('account.confirm') }}</button>
            </div>
          </form>
        }
      </section>
      <section class="card stack">
        <h2>{{ t('account.delete.title') }}</h2>
        <p class="muted small">{{ t('account.delete.hint') }}</p>
        @if (!deleting()) {
          <div class="row"><button st-button variant="danger" type="button" (click)="openDelete()">{{ t('account.delete.open') }}</button></div>
        } @else {
          <form class="stack" (submit)="deleteAccount($event)" novalidate>
            @if (hasPassword()) {
              <st-input [label]="t('account.delete.password')" type="password" autocomplete="current-password" [(value)]="password" [error]="deleteError()" />
            } @else {
              <st-input [label]="t('account.delete.email')" type="email" autocomplete="off" [(value)]="confirmEmail" [error]="deleteError()" />
            }
            @if (auth.user()?.totpEnabled) {
              <st-input [label]="t('account.delete.code')" inputmode="numeric" autocomplete="one-time-code" [(value)]="deleteCode" />
            }
            @if (shared().length) { <p class="err" role="alert">{{ t('account.delete.lastOwner', { names: names(shared()) }) }}</p> }
            @if (alone().length) {
              <label class="chk"><input type="checkbox" [checked]="deleteOwned()" (change)="deleteOwned.set($any($event.target).checked)" />{{ t('account.delete.ownOrgs', { names: names(alone()), days: graceDays }) }}</label>
            }
            @if (stuck().length) { <p class="err" role="alert">{{ t('account.delete.subscription', { names: names(stuck()) }) }}</p> }
            <div class="row">
              <button st-button type="button" (click)="deleting.set(false)">{{ t('common.cancel') }}</button>
              <button st-button variant="danger" type="submit" [loading]="busy()">{{ t('account.delete.confirm') }}</button>
            </div>
          </form>
        }
      </section>
      @if (oidcEnabled() || linked()) {
        <section class="card stack">
          <div class="row"><h2>{{ t(googleBlock() ? 'account.google' : 'account.oidc') }}</h2>@if (linked()) { <st-badge tone="success">{{ t('account.oidcLinked') }}</st-badge> }</div>
          <p class="muted small">{{ t(oidcHint()) }}</p>
          @if (oidcEnabled()) { <div class="row"><button st-button type="button" [loading]="busy()" (click)="linkOidc()">{{ t(oidcAction()) }}</button></div> }
        </section>
      }
    </div>
  `,
  styles: `.notice { margin: 0; padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); } .qr { background: #fff; padding: var(--sp-2); border-radius: var(--r-control); border: 1px solid var(--border); } .secret { word-break: break-all; user-select: all; } .err { color: var(--danger-text); } .chk { display: flex; gap: var(--sp-2); align-items: flex-start; } .codes { display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: var(--sp-2); list-style: none; padding: 0; margin: 0; } .codes code { user-select: all; }`,
})
export class SettingsAccountPage {
  /** `?sso=`: how linking an SSO identity ended (`linked`, or the code of a refusal). */
  readonly sso = input<string>();
  /** `?provider=google`: see LoginPage. */
  readonly provider = input<string>();
  protected readonly auth = inject(Auth);
  private readonly api = inject(AuthApi);
  private readonly toasts = inject(Toasts);
  private readonly router = inject(Router);
  protected readonly t = inject(I18n).t;
  protected readonly enrol = signal<{ secret: string; otpauthUrl: string } | null>(null);
  protected readonly qr = signal('');
  protected readonly code = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly disabling = signal(false);
  protected readonly oidcEnabled = signal(false);
  protected readonly linked = computed(() => !!this.auth.user()?.oidcLinked);
  /** The instance provider is Google. */
  protected readonly google = signal(false);
  protected readonly googleLinked = computed(() => this.linked() && this.auth.user()?.oidcProvider === 'google');
  /** An account linked to another identity (its organization's SSO) keeps the SSO wording, even where the instance provider is Google. */
  protected readonly googleBlock = computed(() => this.googleLinked() || (this.google() && !this.linked()));
  protected readonly oidcHint = computed(() => `account.${this.googleBlock() ? 'google' : 'oidc'}${this.linked() ? 'LinkedHint' : 'Hint'}`);
  protected readonly oidcAction = computed(() => !this.google() ? (this.linked() ? 'account.oidcRelink' : 'account.oidcLink')
    : this.googleLinked() ? 'account.googleRelink' : this.linked() ? 'account.googleReplace' : 'account.googleLink');
  protected readonly linkError = computed(() => ssoNoticeKey(this.sso(), this.provider()));
  /** Backup codes on screen: shown once, right after enabling or regenerating. */
  protected readonly backupCodes = signal<string[] | null>(null);
  protected readonly regenerating = signal(false);
  protected readonly regenCode = signal('');
  protected readonly regenError = signal('');
  protected readonly changing = signal(false);
  protected readonly currentPassword = signal('');
  protected readonly newPassword = signal('');
  protected readonly confirmPassword = signal('');
  protected readonly passwordErrors = signal<{ current?: string; next?: string; confirm?: string; form?: string }>({});
  protected readonly deleting = signal(false);
  protected readonly password = signal('');
  protected readonly confirmEmail = signal('');
  protected readonly deleteCode = signal('');
  protected readonly deleteError = signal('');
  /** Names of the organizations of which the user is the only owner (the server refuses the deletion until they are handed over). */
  protected readonly blocking = signal<BlockingOrg[]>([]);
  protected readonly deleteOwned = signal(false);
  /** Default grace period of ORG_DELETION_GRACE_DAYS, shown as information: the server applies its own value. */
  protected readonly graceDays = 14;
  /** Shared with other members: ownership must change hands first. */
  protected readonly shared = computed(() => this.blocking().filter((o) => !o.soleMember));
  /** Only the user is in them: they can be scheduled for deletion with the account. */
  protected readonly alone = computed(() => this.blocking().filter((o) => o.soleMember && !o.subscriptionActive));
  /** Still billed: the subscription must be cancelled first. */
  protected readonly stuck = computed(() => this.blocking().filter((o) => o.subscriptionActive));
  protected readonly names = (l: BlockingOrg[]) => l.map((o) => o.name).join(', ');
  protected readonly hasPassword = computed(() => this.auth.user()?.hasPassword !== false);

  constructor() { firstValueFrom(this.api.config()).then((c) => { this.oidcEnabled.set(c.oidcEnabled); this.google.set(c.oidcEnabled && c.oidcProvider === 'google'); }, () => undefined); }

  protected openPassword(): void {
    this.currentPassword.set(''); this.newPassword.set(''); this.confirmPassword.set(''); this.passwordErrors.set({}); this.changing.set(true);
  }

  protected async changePassword(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const current = this.currentPassword(), next = this.newPassword();
    const errors = {
      ...(current ? {} : { current: this.t('auth.required') }),
      ...(next.length < 10 || next.length > 256 ? { next: this.t('auth.passwordHint') } : next === current ? { next: this.t('account.password.same') } : {}),
      ...(next === this.confirmPassword() ? {} : { confirm: this.t('reset.mismatch') }),
    };
    this.passwordErrors.set(errors);
    if (Object.keys(errors).length) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.changePassword(current, next));
      this.changing.set(false); this.currentPassword.set(''); this.newPassword.set(''); this.confirmPassword.set('');
      this.toasts.show(this.t('account.password.done'), 'success');
    } catch (err) {
      const s = err instanceof HttpErrorResponse ? err.status : 0;
      if (s === 401) this.passwordErrors.set({ current: this.t('account.password.wrong') });
      else if (s === 400) this.passwordErrors.set({ next: this.t(err instanceof HttpErrorResponse && err.error?.code === 'same_password' ? 'account.password.same' : 'auth.passwordHint') });
      else if (err instanceof HttpErrorResponse && s === 403 && err.error?.ssoRequired) this.passwordErrors.set({ form: this.t('account.password.sso') });
      else this.passwordErrors.set({ form: this.t(s === 429 ? 'auth.tooMany' : 'account.password.failed') });
    } finally { this.busy.set(false); }
  }

  protected async start(): Promise<void> {
    this.busy.set(true); this.error.set(''); this.code.set('');
    try {
      const e = await firstValueFrom(this.api.totpEnroll());
      // qrcode is CommonJS: the production bundle exposes its API as the default export only, so the named import came back undefined there.
      const { default: qrcode } = await import('qrcode');
      this.qr.set(await qrcode.toDataURL(e.otpauthUrl, { margin: 1, width: 192 }));
      this.enrol.set(e);
    } catch { this.toasts.show(this.t('settings.saveFailed'), 'error'); } finally { this.busy.set(false); }
  }

  protected async verify(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return; // a second Enter would send the same one-time code again and answer "invalid"
    const code = this.code().replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) { this.error.set(this.t('auth.2fa.formatApp')); return; }
    this.busy.set(true); this.error.set('');
    try {
      const out = await firstValueFrom(this.api.totpVerify(code));
      const u = this.auth.user();
      if (u) this.auth.user.set({ ...u, totpEnabled: true, backupCodesRemaining: out.backupCodes.length });
      this.backupCodes.set(out.backupCodes);
      this.enrol.set(null); this.toasts.show(this.t('account.enabled'), 'success');
    } catch (err) { this.error.set(this.t(err instanceof HttpErrorResponse && err.status === 401 ? 'auth.2fa.invalid' : authErrorKey(err))); } finally { this.busy.set(false); }
  }

  protected async disable(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const code = cleanSecondFactor(this.code());
    if (!isSecondFactor(code)) { this.error.set(this.t('auth.2fa.format')); return; }
    this.busy.set(true); this.error.set('');
    try {
      await firstValueFrom(this.api.totpDisable(code));
      const u = this.auth.user();
      if (u) this.auth.user.set({ ...u, totpEnabled: false, backupCodesRemaining: undefined });
      this.disabling.set(false); this.backupCodes.set(null); this.regenerating.set(false); this.toasts.show(this.t('account.disabled'), 'success');
    } catch (err) { this.error.set(this.t(err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403) ? 'auth.2fa.invalid' : authErrorKey(err))); } finally { this.busy.set(false); }
  }

  protected async regenerate(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const code = this.regenCode().replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) { this.regenError.set(this.t('auth.2fa.formatApp')); return; }
    this.busy.set(true); this.regenError.set('');
    try {
      const out = await firstValueFrom(this.api.totpBackupCodes(code));
      const u = this.auth.user();
      if (u) this.auth.user.set({ ...u, backupCodesRemaining: out.backupCodes.length });
      this.backupCodes.set(out.backupCodes); this.regenerating.set(false);
      this.toasts.show(this.t('account.backupRegenerated'), 'success');
    } catch (err) { this.regenError.set(this.t(err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403) ? 'auth.2fa.invalid' : authErrorKey(err))); } finally { this.busy.set(false); }
  }

  protected async copyCodes(codes: string[]): Promise<void> {
    try { await navigator.clipboard.writeText(codes.join('\n')); this.toasts.show(this.t('account.backupCopied'), 'success'); }
    catch { this.toasts.show(this.t('account.backupCopyFailed'), 'error'); }
  }

  protected downloadCodes(codes: string[]): void {
    const url = URL.createObjectURL(new Blob([codes.join('\n') + '\n'], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'sheeptrack-backup-codes.txt'; a.click();
    URL.revokeObjectURL(url);
  }

  protected openDelete(): void {
    this.password.set(''); this.confirmEmail.set(''); this.deleteCode.set(''); this.deleteError.set(''); this.blocking.set([]); this.deleteOwned.set(false); this.deleting.set(true);
  }

  protected async deleteAccount(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const code = this.deleteCode().replace(/\s/g, '');
    if (this.hasPassword() ? !this.password() : !this.confirmEmail().trim()) { this.deleteError.set(this.t('auth.required')); return; }
    if (this.auth.user()?.totpEnabled && !/^\d{6}$/.test(code)) { this.deleteError.set(this.t('auth.2fa.formatApp')); return; }
    this.busy.set(true); this.deleteError.set(''); this.blocking.set([]);
    try {
      await firstValueFrom(this.api.deleteAccount({
        ...(this.hasPassword() ? { password: this.password() } : { email: this.confirmEmail().trim() }),
        ...(this.auth.user()?.totpEnabled ? { code } : {}),
        ...(this.deleteOwned() ? { deleteOwnedOrganizations: true } : {}),
      }));
      this.auth.setMe(null);
      this.toasts.show(this.t('account.delete.done'), 'success');
      await this.router.navigate(['/login']);
    } catch (err) {
      const body = err instanceof HttpErrorResponse ? err.error as { code?: string; organizations?: BlockingOrg[] } | null : null;
      if (err instanceof HttpErrorResponse && err.status === 409 && body?.code === 'last_owner') { this.blocking.set(body.organizations ?? []); this.deleteOwned.set(false); }
      else this.deleteError.set(this.t(err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403) ? 'account.delete.invalid' : err instanceof HttpErrorResponse && err.status === 429 ? authErrorKey(err) : 'account.delete.failed'));
    } finally { this.busy.set(false); }
  }

  /** The server returns the IdP URL; the callback links the identity to this session and redirects to `/account?sso=<result>`. */
  protected async linkOidc(): Promise<void> {
    this.busy.set(true);
    try { location.assign((await firstValueFrom(this.api.oidcLink())).url); }
    catch { this.toasts.show(this.t(this.google() ? 'account.googleFailed' : 'account.oidcFailed'), 'error'); this.busy.set(false); }
  }
}
