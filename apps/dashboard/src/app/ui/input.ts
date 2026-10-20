import { ChangeDetectionStrategy, Component, computed, input, model } from '@angular/core';

let uid = 0;

/** Labelled text input. The error message and red border fade in over 150ms (no shake). */
@Component({
  selector: 'st-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label [for]="id">{{ label() }}</label>
    <input [id]="id" [type]="type()" [placeholder]="placeholder()" [value]="value()" [autocomplete]="autocomplete()"
      [required]="required()" [attr.aria-invalid]="error() ? true : null" [attr.aria-describedby]="error() ? id + '-err' : null"
      [attr.inputmode]="inputmode() || null" (input)="value.set($any($event.target).value)" />
    @if (error()) { <p class="err small" [id]="id + '-err'" role="alert">{{ error() }}</p> }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-1); }
    label { font-size: var(--fs-13); font-weight: 560; letter-spacing: var(--track-13); }
    input { min-height: var(--hit); padding: 0 var(--sp-3); background: var(--surface); border: 1px solid var(--border-strong); border-radius: var(--r-control);
      transition: border-color var(--dur-fast) var(--ease); width: 100%; }
    input::placeholder { color: var(--text-2); }
    input[aria-invalid='true'] { border-color: var(--danger); }
    .err { color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); }
  `,
})
export class Input {
  readonly label = input.required<string>();
  readonly value = model('');
  readonly type = input<'text' | 'email' | 'password' | 'url' | 'search'>('text');
  readonly placeholder = input('');
  readonly error = input('');
  readonly required = input(false);
  readonly autocomplete = input('off');
  readonly inputmode = input('');
  protected readonly id = `st-in-${uid++}`;
}
