import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * Text-only empty state: what is missing (title), what filling it brings (description), the next step (action slot:
 * a primary button, or a link to the help page). No illustration. Enters once in 250ms.
 */
@Component({
  selector: 'st-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3>{{ title() }}</h3>
    @if (description()) { <p class="muted">{{ description() }}</p> }
    <div class="action"><ng-content /></div>
  `,
  styles: `
    :host { display: grid; justify-items: center; gap: var(--sp-1); text-align: center; padding: var(--sp-6) var(--sp-4); animation: st-rise-in var(--dur-standard) var(--ease); }
    h3 { font-size: var(--fs-15); line-height: var(--lh-15); letter-spacing: var(--track-15); }
    p { max-width: 48ch; } .action:empty { display: none; } .action { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--sp-2); margin-top: var(--sp-3); }
  `,
})
export class EmptyState {
  readonly title = input.required<string>();
  readonly description = input('');
}
