import { ChangeDetectionStrategy, Component, computed, inject, input, model } from '@angular/core';
import { I18n } from '../core/i18n';
import { RangeKey, defaultCustom } from '../core/filters';
import { Select } from './select';

export interface DateRange { range: RangeKey; from: string | null; to: string | null }

/** Simple period picker: presets, or two native date inputs for a custom range. */
@Component({
  selector: 'st-date-range',
  imports: [Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.chip]': 'chip()' },
  template: `
    <st-select [options]="options()" [value]="value().range" (valueChange)="pick($event)" [label]="t('filters.period')" [hideLabel]="true" [chip]="chip()" />
    @if (value().range === 'custom') {
      <input type="date" [attr.aria-label]="t('filters.from')" [value]="value().from ?? ''" [max]="value().to ?? ''" (change)="patch({ from: $any($event.target).value || null })" />
      <input type="date" [attr.aria-label]="t('filters.to')" [value]="value().to ?? ''" [min]="value().from ?? ''" (change)="patch({ to: $any($event.target).value || null })" />
    }
  `,
  styles: `
    /* The two dates of a custom period wrap under the select when the row is too narrow, never past its edge. */
    :host { display: inline-flex; flex-wrap: wrap; max-width: 100%; min-width: 0; gap: var(--sp-2); align-items: center; }
    input { min-height: var(--hit); padding: 0 var(--sp-2); background: var(--control-bg); color: var(--text); border: 1px solid var(--border-strong); border-radius: var(--r-control); }
    input:focus-visible { outline-offset: 1px; }
    /* chip look: the same tonal pill as st-select [chip] */
    :host(.chip) input { min-height: 36px; background: var(--surface-2); border-color: transparent; border-radius: var(--r-pill); padding-inline: var(--sp-3); font-size: var(--fs-13); font-weight: 600; }
    @media (prefers-contrast: more) { :host(.chip) input { border-color: var(--border-strong); } }
    @media (pointer: coarse) { :host(.chip) input { min-height: var(--hit); } } /* touch: 44px, not the 36px of the fine-pointer chip */
  `,
})
export class DateRangePicker {
  readonly value = model.required<DateRange>();
  readonly chip = input(false);
  /** Time zone of "today" (the project's); the browser's when not given. */
  readonly zone = input<string>();
  readonly presets = input<RangeKey[]>(['1h', '24h', '7d', '30d', '90d', 'custom']);
  protected readonly t = inject(I18n).t;
  protected readonly options = computed(() => this.presets().map((r) => ({ value: r, label: this.t(`range.${r}`) })));
  /** Choosing "Custom" starts from the last 7 days (shown in the inputs), so the screen never says "Custom" over data of another period. */
  protected pick(r: string): void {
    const v = this.value();
    this.patch(r === 'custom' && !v.from && !v.to ? { range: 'custom', ...defaultCustom(new Date(), this.zone()) } : { range: r as RangeKey });
  }
  protected patch(p: Partial<DateRange>): void { this.value.update((v) => ({ ...v, ...p })); }
}
