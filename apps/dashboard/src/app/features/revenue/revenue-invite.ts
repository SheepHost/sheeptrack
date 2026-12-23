import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { store } from '../../core/storage';
import { Workspace } from '../../core/workspace';
import { Button, Sheet } from '../../ui';
import { analysis } from '../analytics-shared/analysis';
import { RevenueForm } from './revenue-form';

const key = (project: string) => `st.revenue.later.${project}`;

/**
 * Offers the revenue setting where its figures would be: only to someone who can change it, while it is not set up, and when the project
 * received an event whose name looks like a purchase in the last 30 days. "Not now" hides it for this project on this browser.
 */
@Component({
  selector: 'st-revenue-invite',
  imports: [Button, RevenueForm, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Nothing to offer: it takes no room in the grid that holds it.
  host: { '[style.display]': "event() ? 'block' : 'none'" },
  template: `
    @if (event(); as e) {
      <section class="card inv" aria-labelledby="rev-invite">
        <div class="txt"><h3 id="rev-invite">{{ t('revenue.invite') }}</h3>
          <p class="muted small">{{ t(e.count === 1 ? 'revenue.inviteText.one' : 'revenue.inviteText', { e: e.name, n: i18n.number(e.count) }) }}</p></div>
        <div class="row">
          <button st-button variant="ghost" type="button" (click)="later()">{{ t('revenue.later') }}</button>
          <button st-button variant="primary" type="button" (click)="open.set(true)">{{ t('revenue.setUp') }}</button>
        </div>
      </section>
      <st-sheet [(open)]="open" [title]="t('revenue.title')">
        @if (open()) { <div class="stack"><p class="muted small">{{ t('revenue.hint') }}</p><st-revenue-form (done)="open.set(false)" /></div> }
      </st-sheet>
    }
  `,
  styles: `
    .inv { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3) var(--sp-5); flex-wrap: wrap; }
    .txt { display: grid; gap: var(--sp-1); flex: 1 1 32ch; min-width: 0; } .row { justify-content: flex-end; margin-left: auto; }
  `,
})
export class RevenueInvite {
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly open = signal(false);
  /** Bumped by "Not now": the browser's storage is not a signal. */
  private readonly hidden = signal(0);
  private readonly project = computed(() => {
    this.hidden();
    const p = this.ws.project();
    return p && p.revenue === null && this.ws.isAdmin() && this.ws.can('manage_project') && !store.get(key(p.id)) ? p.id : null;
  });
  private readonly found = analysis(() => { const p = this.project(); return p ? { p } : null; }, (r) => this.api.revenueSuggestions(r.p), 0);
  protected readonly event = computed(() => (this.project() ? this.found.data()?.events?.[0] ?? null : null));

  protected later(): void { const p = this.project(); if (p) store.set(key(p), '1'); this.hidden.update((n) => n + 1); }
}
