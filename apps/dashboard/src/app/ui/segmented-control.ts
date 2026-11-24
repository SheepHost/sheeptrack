import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';
import { Option } from './select';

/** Radio group with a sliding indicator (transform only; under reduced motion it jumps, no displacement). Arrow keys move selection, roving tabindex. */
@Component({
  selector: 'st-segmented',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'radiogroup', '[attr.aria-label]': 'label()', '[style.--n]': 'options().length', '[style.--i]': 'index()' },
  template: `
    <span class="ind" aria-hidden="true"></span>
    @for (o of options(); track o.value; let i = $index) {
      <button type="button" role="radio" [attr.aria-checked]="o.value === value()" [tabindex]="i === index() ? 0 : -1"
        (click)="value.set(o.value)" (keydown)="key($event)">{{ o.label }}</button>
    }
  `,
  styles: `
    :host { position: relative; display: inline-grid; grid-auto-flow: column; grid-auto-columns: 1fr; padding: 2px; background: var(--surface-2);
      border-radius: var(--r-pill); }
    .ind { position: absolute; inset: 2px auto 2px 2px; width: calc((100% - 4px) / var(--n)); background: var(--surface); border-radius: var(--r-pill); box-shadow: var(--elev-1);
      transform: translateX(calc(var(--i) * 100%)); transition: transform var(--dur-slide) var(--ease); }
    button { position: relative; min-height: calc(var(--hit) - 6px); padding: 0 var(--sp-3); background: none; border: 0; border-radius: var(--r-pill); cursor: pointer;
      font-size: var(--fs-13); font-weight: 560; color: var(--text-2); white-space: nowrap; transition: color var(--dur-instant) var(--ease); }
    button[aria-checked='true'] { color: var(--text); }
    @media (pointer: coarse) { button { min-height: var(--hit); } } /* touch: --hit (44px) like every other control */
  `,
})
export class SegmentedControl {
  readonly options = input.required<Option[]>();
  readonly value = model('');
  readonly label = input('');
  protected readonly index = computed(() => Math.max(0, this.options().findIndex((o) => o.value === this.value())));

  protected key(e: KeyboardEvent): void {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = this.options().length, next = (this.index() + d + n) % n;
    this.value.set(this.options()[next].value);
    queueMicrotask(() => (e.target as HTMLElement).parentElement?.querySelectorAll('button')[next]?.focus());
  }
}
