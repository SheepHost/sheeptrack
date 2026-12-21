import { ChangeDetectionStrategy, Component, input, model, output } from '@angular/core';

let uid = 0;

/** Text input with native suggestions (`<datalist>`: keyboard and screen-reader friendly). Looks like `st-input`. */
@Component({
  selector: 'st-autocomplete',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label [for]="id" [class.sr-only]="hideLabel()">{{ label() }}</label>
    <input [id]="id" type="text" [attr.list]="id + '-list'" [placeholder]="placeholder()" [value]="value()" autocomplete="off" spellcheck="false"
      (input)="value.set($any($event.target).value); typed.emit(value())" />
    <datalist [id]="id + '-list'">@for (o of options(); track o) { <option [value]="o"></option> }</datalist>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-2); }
    label { font-size: var(--fs-13); font-weight: 500; letter-spacing: var(--track-13); }
    input { min-height: var(--hit); padding: 0 var(--sp-3); background: var(--control-bg); border: 1px solid var(--border-strong); border-radius: var(--r-control); width: 100%; }
    input::placeholder { color: var(--text-2); }
  `,
})
export class Autocomplete {
  readonly label = input.required<string>();
  readonly hideLabel = input(false);
  readonly value = model('');
  readonly options = input<string[]>([]);
  readonly placeholder = input('');
  /** Fires on each keystroke: the parent fetches fresh suggestions (debounced on its side). */
  readonly typed = output<string>();
  protected readonly id = `st-ac-${uid++}`;
}

/** Trailing-edge debounce; `cancel` for teardown. */
export function debounce<A extends unknown[]>(fn: (...a: A) => void, ms: number) {
  let t: ReturnType<typeof setTimeout> | undefined;
  const d = (...a: A) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.cancel = () => clearTimeout(t);
  return d;
}
