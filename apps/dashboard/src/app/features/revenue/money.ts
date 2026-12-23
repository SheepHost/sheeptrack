import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { Money } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';

/** Currencies written out before the rest is folded into "and 4 more" (the full list is in the tooltip). */
const SHOWN = 3;

/** Amounts, one line per currency: they are never added together. A dash when there is none. */
@Component({
  selector: 'st-money',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `@for (l of lines(); track $index) { <span class="num">{{ l }}</span> } @empty { - } @if (more()) { <span class="muted small" [title]="rest()">{{ t(more() === 1 ? 'revenue.more.one' : 'revenue.more', { n: more() }) }}</span> }`,
  styles: `:host { display: inline-grid; } span { white-space: nowrap; }`,
})
export class MoneyList {
  readonly amounts = input.required<Money[] | null | undefined>();
  /** Large figures (a tile): the cents go away from 10,000 up. */
  readonly round = input(false);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly all = computed(() => (this.amounts() ?? []).map((m) => this.i18n.money(m.amount, m.currency, this.round())));
  protected readonly lines = computed(() => this.all().slice(0, SHOWN));
  protected readonly more = computed(() => Math.max(0, this.all().length - SHOWN));
  protected readonly rest = computed(() => this.all().slice(SHOWN).join(', '));
}
