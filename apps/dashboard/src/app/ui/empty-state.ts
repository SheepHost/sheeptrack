import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../core/i18n';
import type { GuideSlug } from '../features/help/guide.model'; // type only: the compiler checks every slug used in templates

/**
 * Text-only empty state: what is missing (title), what filling it brings (description), the next step (action slot:
 * a primary button, or a link to the help page). No illustration. Enters once in 250ms.
 */
@Component({
  selector: 'st-empty-state',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h3>{{ title() }}</h3>
    @if (description()) { <p class="muted">{{ description() }}</p> }
    <div class="action"><ng-content /></div>
    @if (help()) { <a class="more small" [routerLink]="['/help', help()]">{{ t('help.readGuide') }}</a> }
  `,
  styles: `
    :host { display: grid; justify-items: center; gap: var(--sp-1); text-align: center; padding: var(--sp-6) var(--sp-4); animation: st-rise-in var(--dur-standard) var(--ease); }
    h3 { font-size: var(--fs-15); line-height: var(--lh-15); letter-spacing: var(--track-15); }
    p { max-width: 48ch; } .action:empty { display: none; } .action { display: flex; flex-wrap: wrap; justify-content: center; gap: var(--sp-2); margin-top: var(--sp-3); }
    .more { margin-top: var(--sp-2); }
  `,
})
export class EmptyState {
  readonly title = input.required<string>();
  readonly description = input('');
  /** Guide slug (`/help/<slug>`) explaining what fills this view. */
  readonly help = input<GuideSlug | ''>('');
  protected readonly t = inject(I18n).t;
}
