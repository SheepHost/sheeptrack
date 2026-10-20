import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/** Light SVG illustration (sheep cloud + trace), one action slot. Enters once in 250ms. */
@Component({
  selector: 'st-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg viewBox="0 0 96 64" width="120" height="80" fill="none" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M26 40c-9 0-12-11-4-14-1-10 12-14 18-7 5-8 19-4 18 6 9 1 9 15 0 15Z" stroke="var(--text-2)" />
      <circle cx="68" cy="34" r="5" stroke="var(--text-2)" />
      <path d="M32 40v6M52 40v6" stroke="var(--text-2)" />
      <path d="M12 54h16l5-6 6 10 6-8 5 4h30" stroke="var(--danger)" />
    </svg>
    <h3>{{ title() }}</h3>
    @if (description()) { <p class="muted">{{ description() }}</p> }
    <div class="action"><ng-content /></div>
  `,
  styles: `
    :host { display: grid; justify-items: center; gap: var(--sp-2); text-align: center; padding: var(--sp-7) var(--sp-4); animation: st-rise-in var(--dur-standard) var(--ease); }
    p { max-width: 42ch; } .action:empty { display: none; } .action { margin-top: var(--sp-2); }
  `,
})
export class EmptyState {
  readonly title = input.required<string>();
  readonly description = input('');
}
