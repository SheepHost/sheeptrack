import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Toasts } from '../../ui';
import { HelpLink } from '../help/help-link';
import { authErrorKey } from '../login/login.page';

/** My account (/account, from the user menu): TOTP enrolment (FR-PRJ-05). Theme, motion, transparency and language live in the Preferences sheet of the shell. */
@Component({
  selector: 'st-settings-account-page',
  imports: [HelpLink, Badge, Button, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head"><h1>{{ t('account.title') }}</h1><st-help-link view="account" /></div>
      <section class="card stack">
        <h2>{{ t('account.profile') }}</h2>
        <p><strong>{{ auth.user()?.name || auth.user()?.email }}</strong> <span class="muted small">{{ auth.user()?.email }}</span></p>
      </section>
      <section class="card stack">
        <div class="row"><h2>{{ t('account.totp') }}</h2>
          <st-badge [tone]="auth.user()?.totpEnabled ? 'success' : 'neutral'">{{ auth.user()?.totpEnabled ? t('account.on') : t('account.off') }}</st-badge></div>
        <p class="muted small">{{ t('account.totpHint') }}</p>
        @if (auth.user()?.totpEnabled) {
          <p class="small">{{ t('account.disableHint') }}</p>
          @if (!disabling()) {
            <div class="row"><button st-button variant="danger" type="button" (click)="disabling.set(true); code.set(''); error.set('')">{{ t('account.disable') }}</button></div>
          } @else {
            <form class="stack" (submit)="disable($event)" novalidate>
              <p class="small">{{ t('account.disableCode') }}</p>
              <st-input [label]="t('auth.2fa.code')" inputmode="numeric" autocomplete="one-time-code" [(value)]="code" [error]="error()" />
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
      @if (oidcEnabled()) {
        <section class="card stack">
          <h2>{{ t('account.oidc') }}</h2>
          <p class="muted small">{{ t('account.oidcHint') }}</p>
          <div class="row"><button st-button type="button" [loading]="busy()" (click)="linkOidc()">{{ t('account.oidcLink') }}</button></div>
        </section>
      }
    </div>
  `,
  styles: `.qr { background: #fff; padding: var(--sp-2); border-radius: var(--r-control); border: 1px solid var(--border); } .secret { word-break: break-all; user-select: all; }`,
})
export class SettingsAccountPage {
  protected readonly auth = inject(Auth);
  private readonly api = inject(AuthApi);
  private readonly toasts = inject(Toasts);
  protected readonly t = inject(I18n).t;
  protected readonly enrol = signal<{ secret: string; otpauthUrl: string } | null>(null);
  protected readonly qr = signal('');
  protected readonly code = signal('');
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly disabling = signal(false);
  protected readonly oidcEnabled = signal(false);

  constructor() { firstValueFrom(this.api.config()).then((c) => this.oidcEnabled.set(c.oidcEnabled), () => undefined); }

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
    if (!/^\d{6}$/.test(code)) { this.error.set(this.t('auth.2fa.format')); return; }
    this.busy.set(true); this.error.set('');
    try {
      await firstValueFrom(this.api.totpVerify(code));
      const u = this.auth.user();
      if (u) this.auth.user.set({ ...u, totpEnabled: true });
      this.enrol.set(null); this.toasts.show(this.t('account.enabled'), 'success');
    } catch (err) { this.error.set(this.t(err instanceof HttpErrorResponse && err.status === 401 ? 'auth.2fa.invalid' : authErrorKey(err))); } finally { this.busy.set(false); }
  }

  protected async disable(e: Event): Promise<void> {
    e.preventDefault();
    if (this.busy()) return;
    const code = this.code().replace(/\s/g, '');
    if (!/^\d{6}$/.test(code)) { this.error.set(this.t('auth.2fa.format')); return; }
    this.busy.set(true); this.error.set('');
    try {
      await firstValueFrom(this.api.totpDisable(code));
      const u = this.auth.user();
      if (u) this.auth.user.set({ ...u, totpEnabled: false });
      this.disabling.set(false); this.toasts.show(this.t('account.disabled'), 'success');
    } catch (err) { this.error.set(this.t(err instanceof HttpErrorResponse && (err.status === 401 || err.status === 403) ? 'auth.2fa.invalid' : authErrorKey(err))); } finally { this.busy.set(false); }
  }

  /** The server returns the IdP URL; the callback links the identity to this session and redirects to `/`. */
  protected async linkOidc(): Promise<void> {
    this.busy.set(true);
    try { location.assign((await firstValueFrom(this.api.oidcLink())).url); }
    catch { this.toasts.show(this.t('account.oidcFailed'), 'error'); this.busy.set(false); }
  }
}
