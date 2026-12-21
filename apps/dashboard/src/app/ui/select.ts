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
      <select [id]="id" [value]="value()" [disabled]="disabled()" (change)="pick($any($event.target))">
        @for (o of options(); track o.value) { <option [value]="o.value" [selected]="o.value === value()">{{ o.label }}</option> }
      </select>
      <st-icon class="chev" [icon]="chevron" [size]="16" />
    </span>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-2); min-width: 0; flex: none; }
    label { font-size: var(--fs-13); letter-spacing: var(--track-13); font-weight: 500; }
    .wrap { position: relative; display: block; }
    /* Field: --control-bg (white in a grey card in light), control edge at 3:1, the global 2px focus ring */
    select { appearance: none; width: 100%; min-height: var(--hit); padding: 0 calc(var(--sp-3) + 20px) 0 var(--sp-3); background: var(--control-bg); color: var(--text);
      border: 1px solid var(--border-strong); border-radius: var(--r-control); cursor: pointer; text-overflow: ellipsis; transition: border-color var(--dur-instant) var(--ease); }
    select:hover { border-color: var(--text-2); }
    select:disabled { opacity: 0.55; cursor: not-allowed; }
    select:disabled:hover { border-color: var(--border-strong); }
    .chev { position: absolute; right: var(--sp-2); top: 50%; translate: 0 -50%; pointer-events: none; color: var(--text-2); }
    /* Filter chip: tonal pill, no outline (the chevron and the text name the control). Used by the toolbar. */
    :host(.chip) select { min-height: 36px; padding-inline: var(--sp-4) calc(var(--sp-4) + 18px); background: var(--surface-2); border-color: transparent; border-radius: var(--r-pill); font-weight: 600; font-size: var(--fs-13); letter-spacing: var(--track-13); text-align: start; text-align-last: start; field-sizing: content; /* sized by the picked option, not the longest one */
      transition: background-color var(--dur-instant) var(--ease); }
    :host(.chip) select:hover { background: color-mix(in srgb, var(--surface-2) 90%, var(--text)); border-color: transparent; }
    @media (prefers-contrast: more) { :host(.chip) select { border-color: var(--border-strong); } }
    :host(.chip) .chev { right: var(--sp-3); }
    /* 16px on touch screens: iOS Safari zooms the page when a focused field is smaller */
    @media (pointer: coarse) { :host(.chip) select { min-height: var(--hit); font-size: 16px; } }
  `,
})
export class Select {
  readonly options = input.required<Option[]>();
  readonly value = model('');
  readonly label = input('');
  readonly hideLabel = input(false);
  readonly disabled = input(false);
  /** Tonal pill look for filter bars; form fields keep the outlined default. */
  readonly chip = input(false);
  /** The parent may refuse the choice (a menu entry that is an action): the control then goes back to the value it kept. */
  protected pick(el: HTMLSelectElement): void { this.value.set(el.value); el.value = this.value(); }
  protected readonly chevron = ChevronDown;
  protected readonly id = `st-sel-${uid++}`;
}
