import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import type { RevenueAnalysis } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { Badge, Column, Stat, Table } from '../../ui';
import { sharedComparisons } from './exp.model';

/** Results of a revenue goal: revenue per exposed person for each variant, compared with the control. */
@Component({
  selector: 'st-exp-revenue',
  imports: [Badge, Stat, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (a().sampleRatio?.mismatch) { <p class="notice small warn" role="alert">{{ t('exp.mismatch', { split: split() }) }}</p> }
    <div class="tiles">
      <section class="card tile"><st-stat [label]="t('exp.exposed')" [value]="exposed()" /></section>
      <section class="card tile"><st-stat [label]="t('overview.buyers')" [value]="buyers()" /></section>
      <section class="card tile"><span class="lbl">{{ t('exp.verdict') }}</span>
        <strong class="verdict">{{ a().leader ? t('exp.leader', { v: a().leader! }) : t('exp.undecided') }}</strong>
        <span class="hint">{{ a().reliable ? t('exp.revenue.test') : t('exp.revenue.tooFew', { n: a().minBuyersPerVariant }) }}</span></section>
      <section class="card tile"><span class="lbl">{{ t('exp.minSample') }}</span>
        <strong class="big num">{{ a().minSampleSizePerVariant ? i18n.number(a().minSampleSizePerVariant!) : '-' }}</strong>
        <span class="hint">{{ !a().minSampleSizePerVariant ? t('exp.revenue.noSample') : a().sampleSizeReached ? t('exp.sampleOk') : t('exp.sampleWait') }}</span></section>
    </div>
    <section class="card stack">
      <st-table [columns]="cols()" [rows]="rows()" [caption]="t('exp.title')" [stack]="true">
        <ng-template #stCell let-row let-col="col">
          @if (col.key === 'variant') { <span class="mono">{{ row.variant }}</span> @if (row.control) { <st-badge>{{ t('exp.control') }}</st-badge> } }
          @else if (col.key === 'sig') { @if (row.sig !== null) { <st-badge [tone]="row.sig ? 'success' : 'neutral'">{{ t(row.sig ? 'exp.yes' : 'exp.no') }}</st-badge> } }
          @else { {{ row[col.key] }} }
        </ng-template>
      </st-table>
      <p class="small muted">{{ t('exp.revenue.rule') }}</p>
      @if (compared(); as n) { <p class="small muted">{{ t('exp.perComparison', { n, a: short(100 * a().alpha), p: i18n.number(+a().alphaPerComparison.toFixed(4)) }) }}</p> }
      @if (a().otherCurrencies.length) { <p class="small muted">{{ t('exp.revenue.others', { c: a().currency, list: others() }) }}</p> }
    </section>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-5); grid-template-columns: minmax(0, 1fr); }
    .tiles { display: grid; gap: var(--sp-4); grid-template-columns: repeat(2, minmax(0, 1fr)) repeat(2, minmax(0, 1.5fr)); }
    @media (max-width: 1100px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    @media (max-width: 420px) { .tiles > :nth-child(n+3) { grid-column: 1 / -1; } }
    .card.tile { display: grid; gap: var(--sp-1); align-content: start; min-height: 90px; padding: 12px var(--sp-4) 13px; }
    .lbl { font-size: var(--fs-13); line-height: var(--lh-13); font-weight: 500; color: var(--text-2); }
    .big { font-size: 1.625rem; line-height: 1.1; letter-spacing: -0.025em; font-weight: 650; }
    .verdict { font-size: var(--fs-17); line-height: var(--lh-17); letter-spacing: var(--track-17); font-weight: 650; overflow-wrap: anywhere; }
    .hint { font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); color: var(--text-2); }
    .notice { padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); } .warn { color: var(--warning-text); }
    .mono { font-family: var(--font-mono); font-size: var(--fs-13); }
  `,
})
export class ExpRevenue {
  readonly a = input.required<RevenueAnalysis>();
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly exposed = computed(() => this.a().variants.reduce((n, v) => n + v.exposed, 0));
  protected readonly buyers = computed(() => this.a().variants.reduce((n, v) => n + v.buyers, 0));
  protected readonly compared = computed(() => sharedComparisons(this.a()));
  protected short(x: number): string { return this.i18n.number(+x.toFixed(1)); }
  private readonly money = (v: number) => this.i18n.money(v, this.a().currency);
  private readonly signed = (v: number, s: string) => (v > 0 ? `+${s}` : s);
  protected readonly cols = computed((): Column[] => [
    { key: 'variant', label: this.t('exp.variant') }, { key: 'exposed', label: this.t('exp.revenue.exposed'), num: true }, { key: 'buyers', label: this.t('overview.buyers'), num: true },
    { key: 'revenue', label: this.t('overview.revenue'), num: true }, { key: 'perUser', label: this.t('exp.revenue.perUser'), num: true }, { key: 'lift', label: this.t('exp.lift'), num: true },
    { key: 'ci', label: this.t('exp.ci', { n: this.short(100 * (1 - this.a().alphaPerComparison)) }), num: true }, { key: 'p', label: 'p', num: true }, { key: 'sig', label: this.t('exp.significant') },
  ]);
  protected readonly rows = computed(() => this.a().variants.map((v) => {
    const c = v.comparison;
    return {
      variant: v.variant, control: v.variant === this.a().control, exposed: this.i18n.number(v.exposed), buyers: this.i18n.number(v.buyers), revenue: this.money(v.revenue), perUser: this.money(v.perUser),
      lift: c?.relativeLift == null ? '-' : this.signed(c.relativeLift, this.i18n.pct(c.relativeLift)), ci: c ? `[${this.money(c.ci[0])}; ${this.money(c.ci[1])}]` : '-',
      p: !c ? '-' : c.pValue < 0.0001 ? `< ${this.i18n.number(0.0001, 4)}` : this.i18n.number(c.pValue, 4), sig: c ? c.significant : null,
    };
  }));
  protected readonly others = computed(() => this.a().otherCurrencies.map((o) => `${o.currency ?? this.t('revenue.noCurrency')} (${this.i18n.number(o.purchases)})`).join(', '));
  protected readonly split = computed(() => {
    const n = this.exposed(), want = this.a().sampleRatio?.expected ?? {}, pc = (x: number) => `${this.short(100 * x)}${this.i18n.pctSign()}`;
    return this.a().variants.map((v) => `${v.variant} ${pc(v.exposed / n)} (${pc(want[v.variant] ?? 0)})`).join(', ');
  });
}
