import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Toasts } from '../../ui';
import { AdminApi } from './admin.api';
import { errorText } from './admin-common';
import { parseGrant } from './admin-credits.logic';

/** Administration > Organization: the credit balance and a manual adjustment (+ or - points, with a reason kept in the history). */
@Component({
  selector: 'st-admin-org-credits',
  imports: [Badge, Button, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="o-credits" data-test="admin-org-credits">
      <div class="between"><h3 id="o-credits">{{ t('admin.credits.title') }}</h3>
        <st-badge [tone]="enabled() ? 'success' : 'neutral'">{{ t(enabled() ? 'admin.credits.on' : 'admin.credits.off') }}</st-badge></div>
      <p><span class="muted small">{{ t('admin.credits.balance') }}</span>&ngsp;<strong class="num" data-test="admin-credit-balance" [class.neg]="balance() <= 0">{{ t('credits.points', { n: i18n.number(balance()) }) }}</strong></p>
      <form class="grant" (submit)="grant($event)" novalidate>
        <st-input [label]="t('admin.credits.points')" inputmode="numeric" placeholder="500 / -100" [value]="points()" (valueChange)="points.set($event)" [error]="errors()['points'] ?? ''" />
        <st-input [label]="t('admin.credits.reason')" [value]="reason()" (valueChange)="reason.set($event)" [error]="errors()['reason'] ?? ''" />
        <button st-button type="submit" [loading]="busy()" [disabled]="busy()">{{ t('admin.credits.grant') }}</button>
      </form>
      <p class="muted small">{{ t('admin.credits.grantHint') }}</p>
    </section>
  `,
  styles: `
    h3 { margin: 0; } p { margin: 0; } .between { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); }
    .neg { color: var(--danger-text); }
    .grant { display: grid; gap: var(--sp-3); grid-template-columns: minmax(0, 10rem) minmax(0, 1fr) auto; align-items: end; }
    @media (max-width: 720px) { .grant { grid-template-columns: 1fr; } }
  `,
})
export class AdminOrgCredits {
  readonly orgId = input.required<string>();
  readonly balance = input(0);
  readonly enabled = input(false);
  /** The balance changed: the page reads the organization again. */
  readonly changed = output<void>();
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  protected readonly points = signal('');
  protected readonly reason = signal('');
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly busy = signal(false);

  protected async grant(ev: Event) {
    ev.preventDefault();
    if (this.busy()) return;
    const r = parseGrant(this.points(), this.reason());
    this.errors.set(r.ok ? {} : Object.fromEntries(Object.entries(r.errors).map(([k, v]) => [k, this.t(v)])));
    if (!r.ok) return;
    this.busy.set(true);
    try {
      await firstValueFrom(this.api.grantCredits(this.orgId(), r.points, r.reason));
      this.toasts.show(this.t('admin.credits.granted'), 'success');
      this.points.set(''); this.reason.set('');
      this.changed.emit();
    } catch (e) { this.toasts.show(errorText(this.t, e, 'admin.err.save'), 'error'); }
    this.busy.set(false);
  }
}
