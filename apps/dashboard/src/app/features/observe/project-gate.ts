import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, EmptyState } from '../../ui';

/** Shows the view, or an empty state when the organization has no project yet. */
@Component({
  selector: 'st-project-gate',
  imports: [Button, EmptyState, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ws.project() || ws.loading() || !ws.orgs().length) {
      <ng-content />
    } @else {
      <div class="page"><st-empty-state [title]="t('observe.noProject')" [description]="t('observe.noProjectHint')" [help]="'prise-en-main'">
        <a st-button variant="primary" routerLink="/projects" [queryParams]="filters.params()">{{ t('nav.projects') }}</a>
      </st-empty-state></div>
    }
  `,
  styles: `:host { display: block; }`,
})
export class ProjectGate {
  protected readonly ws = inject(Workspace);
  protected readonly filters = inject(GlobalFilters);
  protected readonly t = inject(I18n).t;
}
