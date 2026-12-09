import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AuthApi } from '../../core/api';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Toasts } from '../../ui';
import { HelpLink } from '../help/help-link';
import { authErrorKey } from '../login/login.page';
import { cleanSecondFactor, isSecondFactor } from '../login/second-factor';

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
      @if (oidcEnabled()) {
        <section class="card stack">
          <h2>{{ t('account.oidc') }}</h2>
          <p class="muted small">{{ t('account.oidcHint') }}</p>
          <div class="row"><button st-button type="button" [loading]="busy()" (click)="linkOidc()">{{ t('account.oidcLink') }}</button></div>
        </section>
      }
    </div>
  `,
  styles: `.qr { background: #fff; padding: var(--sp-2); border-radius: var(--r-control); border: 1px solid var(--border); } .secret { word-break: break-all; user-select: all; } .codes { display: grid; grid-template-columns: repeat(auto-fill, minmax(9.5rem, 1fr)); gap: var(--sp-2); list-style: none; padding: 0; margin: 0; } .codes code { user-select: all; }`,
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
  /** Backup codes on screen: shown once, right after enabling or regenerating. */
  protected readonly backupCodes = signal<string[] | null>(null);
  protected readonly regenerating = signal(false);
  protected readonly regenCode = signal('');
  protected readonly regenError = signal('');

  constructor() { firstValueFrom(this.api.config()).then((c) => this.oidcEnabled.set(c.oidcEnabled), () => undefined); }

  protected async start(): Promise<void> {
    this.busy.set(true); this.error.set(''); this.code.set('');
    try {
      const e = await firstValueFrom(this.api.totpEnroll());
      const { toDataURL } = await import('qrcode');
      this.qr.set(await toDataURL(e.otpauthUrl, { margin: 1, width: 192 }));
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

  /** The server returns the IdP URL; the callback links the identity to this session and redirects to `/`. */
  protected async linkOidc(): Promise<void> {
    this.busy.set(true);
    try { location.assign((await firstValueFrom(this.api.oidcLink())).url); }
    catch { this.toasts.show(this.t('account.oidcFailed'), 'error'); this.busy.set(false); }
  }
}
