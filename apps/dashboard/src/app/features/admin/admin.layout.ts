import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { I18n } from '../../core/i18n';
import { ViewTabs } from '../../ui/view-tabs';

@Component({
  selector: 'st-admin-layout',
  imports: [RouterOutlet, ViewTabs],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="head">
        <h1>{{ t('nav.admin') }}</h1>
        <p class="muted small">{{ t('admin.intro') }}</p>
        <st-view-tabs [tabs]="tabs()" [label]="t('nav.admin')" />
      </div>
      <router-outlet />
    </div>
  `,
  styles: `
    .head { display: grid; gap: var(--sp-1); } p { margin: 0; max-width: 70ch; }
  `,
})
export class AdminLayout {
  protected readonly t = inject(I18n).t;
  protected readonly tabs = computed(() => ['overview', 'organizations', 'plans', 'billing', 'licenses'].map((k) => ({ path: `/admin/${k}`, label: this.t(`admin.tab.${k}`) })));
}
