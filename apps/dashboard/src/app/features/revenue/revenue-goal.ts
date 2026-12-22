import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, resource, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, RevenueResult } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Select } from '../../ui';
import { valueOf } from '../observe/format';
import { currencyOptions } from './revenue.logic';

/** The "revenue" goal in the experiment dialog: what is measured, in which currency, or how to set revenue up first. `currency` stays empty until the goal can be used. */
@Component({
  selector: 'st-revenue-goal',
  imports: [RouterLink, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (!setting()) {
      <p class="small" role="status">{{ t(canEdit() ? 'exp.goal.revenueSetup' : 'exp.goal.revenueAsk') }}
        @if (canEdit()) { <a routerLink="/settings/project" fragment="revenue" [queryParams]="filters.params()">{{ t('revenue.setUp') }}</a> }</p>
    } @else {
      @if (setting()!.currencyProperty) { <st-select [label]="t('revenue.currency')" [options]="options()" [value]="currency()" (valueChange)="currency.set($event)" /> }
      <p class="small muted">{{ t('exp.goal.revenueHint', { e: setting()!.event }) }}</p>
    }
    @if (error()) { <p class="err small" role="alert">{{ error() }}</p> }
  `,
  styles: `:host { display: grid; gap: var(--sp-2); } .err { color: var(--danger-text); }`,
})
export class RevenueGoal {
  readonly currency = model.required<string>();
  readonly error = input('');
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  private readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  protected readonly t = this.i18n.t;
  protected readonly setting = computed(() => this.ws.project()?.revenue ?? null);
  protected readonly canEdit = computed(() => this.ws.isAdmin() && this.ws.can('manage_project'));
  /** The currencies sold in over the last 30 days, the busiest first. */
  private readonly sold = resource({
    params: () => { const p = this.ws.project(); return p?.revenue?.currencyProperty ? p.id : undefined; },
    loader: async ({ params }) => (await firstValueFrom(this.api.run<RevenueResult>(params, 'revenue', { filters: { lastDays: 30 } }))).amounts.flatMap((m) => (m.currency ? [m.currency] : [])),
  });
  protected readonly options = computed(() => [...(this.currency() ? [] : [{ value: '', label: this.t('revenue.choose') }]), ...currencyOptions(this.i18n.lang(), valueOf(this.sold) ?? [])]);

  constructor() {
    effect(() => {
      const s = this.setting(), first = valueOf(this.sold)?.[0];
      untracked(() => { const v = s?.currency ?? (s ? this.currency() || first || '' : ''); if (v !== this.currency()) this.currency.set(v); });
    });
  }
}
