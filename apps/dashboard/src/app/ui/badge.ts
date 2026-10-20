import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Small mono status pill. Colour is never the only signal: always carries text. */
@Component({
  selector: 'st-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class]': 'tone()' },
  template: `<ng-content />`,
  styles: `
    :host { display: inline-flex; align-items: center; height: 20px; padding: 0 var(--sp-2); border-radius: 6px; font: 500 var(--fs-12)/1 var(--font-mono);
      letter-spacing: 0.02em; background: var(--surface-2); color: var(--text-2); border: 1px solid var(--border); }
    :host(.primary) { background: var(--primary-tint); color: var(--primary-text); border-color: transparent; }
    :host(.success) { color: var(--success); } :host(.warning) { color: var(--warning); }
    :host(.danger) { color: var(--danger-text); } :host(.info) { color: var(--info); }
  `,
})
export class Badge {
  readonly tone = input<'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info'>('neutral');
}
