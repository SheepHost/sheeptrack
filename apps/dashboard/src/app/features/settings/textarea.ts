import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';

let uid = 0;

/** Multi-line twin of <st-input> (the kit has none): same label/hint/error layout. */
@Component({
  selector: 'st-textarea',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label [for]="id">{{ label() }}</label>
    <textarea [id]="id" [rows]="rows()" [value]="value()" [placeholder]="placeholder()" [attr.aria-invalid]="error() ? true : null" [attr.aria-describedby]="id + '-d'" spellcheck="false"
      (input)="value.set($any($event.target).value)"></textarea>
    <p [id]="id + '-d'" class="small" [class.err]="error()">{{ error() || hint() }}</p>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-2); }
    label { font-size: var(--fs-13); font-weight: 560; }
    textarea { width: 100%; padding: var(--sp-2) var(--sp-3); resize: vertical; background: var(--control-bg); color: var(--text); font-family: var(--font-mono); font-size: var(--fs-13);
      border: 1px solid var(--border-strong); border-radius: var(--r-control); }
    textarea[aria-invalid='true'] { border-color: var(--danger-text); }
    p { color: var(--text-2); min-height: 1em; } .err { color: var(--danger-text); }
  `,
})
export class Textarea {
  readonly label = input.required<string>();
  readonly value = model('');
  readonly rows = input(3);
  readonly placeholder = input('');
  readonly hint = input('');
  readonly error = input('');
  protected readonly id = `st-ta-${uid++}`;
}
