import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, inject } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n';
import { RevenueForm } from '../revenue/revenue-form';

/** "Revenue" section of Settings > Project (admins only). Saved on its own, like the retention section. */
@Component({
  selector: 'st-settings-revenue',
  imports: [RevenueForm, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" id="revenue" aria-labelledby="rev-title">
      <header class="stack head"><h2 id="rev-title">{{ t('revenue.title') }}</h2>
        <p class="muted small">{{ t('revenue.hint') }} <a routerLink="/help/revenu">{{ t('help.readGuide') }}</a></p></header>
      <st-revenue-form />
    </section>
  `,
  styles: `:host { display: block; } .head { gap: var(--sp-1); }`,
})
export class SettingsRevenue {
  protected readonly t = inject(I18n).t;
  constructor() {
    // Reached from "set up revenue" (/settings/project#revenue): the section is below the fold and appears once the project is loaded.
    const at = inject(ActivatedRoute).snapshot.fragment, el = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    if (at === 'revenue') afterNextRender(() => el.scrollIntoView?.({ block: 'start' }));
  }
}
