import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Button, Toasts } from '../../ui';

const ISSUE = 'node ee/tools/issue-license.mjs --key ~/.config/sheeptrack/license-signing-key.pem \\\n  --licensee "Acme SAS" --instance analytics.acme.com --modules sso,ai_replay --days 365';
const TEST = 'node ee/tools/issue-license.mjs --test --licensee "Test" --instance localhost --modules sso --days 7';

/**
 * Licence keys (self-hosted customers) are signed with a private key that never leaves the operator's machine: the browser cannot and must
 * not hold it. This page only explains the command.
 */
@Component({
  selector: 'st-admin-licenses',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="l-title">
      <h2 id="l-title">{{ t('admin.tab.licenses') }}</h2>
      <p>{{ t('admin.lic.intro') }}</p>
      <p class="note" role="note">{{ t('admin.lic.why') }}</p>
      <h3>{{ t('admin.lic.issue') }}</h3>
      <pre class="code" tabindex="0" data-test="issue-cmd"><code>{{ issue }}</code></pre>
      <div class="row"><button st-button size="sm" type="button" (click)="toasts.copy(issue, 'admin.lic.copied')">{{ t('admin.lic.copy') }}</button></div>
      <p class="muted small">{{ t('admin.lic.options') }}</p>
      <h3>{{ t('admin.lic.test') }}</h3>
      <pre class="code" tabindex="0"><code>{{ test }}</code></pre>
      <div class="row"><button st-button size="sm" type="button" (click)="toasts.copy(test, 'admin.lic.copied')">{{ t('admin.lic.copy') }}</button></div>
      <p class="muted small">{{ t('admin.lic.testNote') }}</p>
    </section>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    p { margin: 0; max-width: 72ch; } .note { padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    .code { margin: 0; padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; font-family: var(--font-mono); font-size: var(--fs-13); line-height: 1.5; }
    .code:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  `,
})
export class AdminLicensesPage {
  protected readonly t = inject(I18n).t;
  protected readonly toasts = inject(Toasts);
  protected readonly issue = ISSUE;
  protected readonly test = TEST;
}
