import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Button, EmptyState } from '../../ui';

/** Empty state of an analysis whose project never received anything (see everReceived): the filters are not the problem, the SDK is missing. */
@Component({
  selector: 'st-not-installed',
  imports: [Button, EmptyState, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-empty-state [title]="t('overview.empty')" [description]="t('overview.emptyHint')" [help]="'installer-sdk-web'">
      <a st-button variant="primary" routerLink="/settings/install" [queryParams]="filters.params()">{{ t('overview.install') }}</a>
    </st-empty-state>
  `,
})
export class NotInstalled {
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
}
