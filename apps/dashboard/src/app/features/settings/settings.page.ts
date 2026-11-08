import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';

/** Settings layout: tabs + child outlet. Add a tab = add a child route in settings.routes.ts and a link here. */
@Component({
  selector: 'st-settings',
  imports: [RouterOutlet, RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page" style="padding-bottom: 0">
      <h1>{{ t('nav.settings') }}</h1>
      <nav class="tabs" [attr.aria-label]="t('nav.settings')">
        @for (tab of tabs; track tab) {
          <a [routerLink]="tab" [queryParams]="filters.params()" routerLinkActive="active" ariaCurrentWhenActive="page">{{ t('settings.' + tab) }}</a>
        }
      </nav>
    </div>
    <router-outlet />
  `,
  styles: `
    .tabs { display: flex; gap: var(--sp-1); border-bottom: 1px solid var(--border); overflow-x: auto; overflow-y: hidden; }
    .tabs a { display: inline-flex; align-items: center; min-height: var(--hit); padding: 0 var(--sp-3); color: var(--text-2); text-decoration: none; font-weight: 520;
      border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
    .tabs a.active { color: var(--primary-text); border-bottom-color: var(--primary-text); }
  `,
})
export class SettingsPage {
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
  protected readonly tabs = ['project', 'install', 'keys', 'mcp', 'team', 'retention', 'account'];
}
