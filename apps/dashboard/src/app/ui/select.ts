import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { ChevronDown } from 'lucide-angular';
import { Icon } from './icon';

export interface Option { value: string; label: string }
let uid = 0;

/** Native <select> (keyboard, mobile pickers and screen readers for free) dressed in the kit's look. */
@Component({
  selector: 'st-select',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.chip]': 'chip()' },
  template: `
    @if (label()) { <label [for]="id" [class.sr-only]="hideLabel()">{{ label() }}</label> }
    <span class="wrap">
      <select [id]="id" [value]="value()" (change)="value.set($any($event.target).value)">
        @for (o of options(); track o.value) { <option [value]="o.value" [selected]="o.value === value()">{{ o.label }}</option> }
      </select>
      <st-icon class="chev" [icon]="chevron" [size]="16" />
    </span>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-2); min-width: 0; flex: none; }
    label { font-size: var(--fs-13); font-weight: 560; }
    .wrap { position: relative; display: block; }
    select { appearance: none; width: 100%; min-height: var(--hit); padding: 0 calc(var(--sp-3) + 20px) 0 var(--sp-3); background: var(--surface); color: var(--text);
      border: 1px solid var(--border-strong); border-radius: var(--r-control); cursor: pointer; text-overflow: ellipsis; }
    .chev { position: absolute; right: var(--sp-2); top: 50%; translate: 0 -50%; pointer-events: none; color: var(--text-2); }
    /* Filter chip: tonal pill, no outline (the chevron and the text name the control). Used by the toolbar. */
    :host(.chip) select { min-height: 36px; padding-inline: var(--sp-4) calc(var(--sp-4) + 18px); background: var(--surface-2); border-color: transparent; border-radius: var(--r-pill); font-weight: 560; font-size: var(--fs-13); text-align: start; text-align-last: start; field-sizing: content; /* sized by the picked option, not the longest one */
      transition: background-color var(--dur-instant) var(--ease); }
    :host(.chip) select:hover { background: color-mix(in srgb, var(--surface-2) 85%, var(--text)); }
    :host(.chip) .chev { right: var(--sp-3); }
    @media (pointer: coarse) { :host(.chip) select { min-height: var(--hit); } }
  `,
})
export class Select {
  readonly options = input.required<Option[]>();
  readonly value = model('');
  readonly label = input('');
  readonly hideLabel = input(false);
  /** Tonal pill look for filter bars; form fields keep the outlined default. */
  readonly chip = input(false);
  protected readonly chevron = ChevronDown;
  protected readonly id = `st-sel-${uid++}`;
}
