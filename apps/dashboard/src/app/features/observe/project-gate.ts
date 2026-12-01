import { ChangeDetectionStrategy, Component, effect, inject, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Auth } from '../../core/auth';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, EmptyState } from '../../ui';
import { LoadError } from './load-error';

/** Shows the view. An organization without any project goes to the Welcome screen (create the first one); the empty state covers the moment before. */
@Component({
  selector: 'st-project-gate',
  imports: [Button, EmptyState, LoadError, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <!-- one <ng-content> only: with two, Angular projects the content into the last one and nothing shows in the other branch -->
    @if (!ws.project() && ws.loadError()) {
      <div class="page"><st-load-error (retry)="ws.refresh()" /></div>
    } @else if (ws.project() || ws.loading() || !ws.orgs().length) {
      <ng-content />
    } @else {
      <div class="page"><st-empty-state [title]="t('observe.noProject')" [description]="t('observe.noProjectHint')" [help]="'prise-en-main'">
        <a st-button variant="primary" routerLink="/projects" [queryParams]="filters.params()">{{ t('projects.createOne') }}</a>
      </st-empty-state></div>
    }
  `,
  styles: `:host { display: block; }`,
})
export class ProjectGate {
  protected readonly ws = inject(Workspace);
  protected readonly filters = inject(GlobalFilters);
  protected readonly t = inject(I18n).t;

  constructor() {
    const router = inject(Router), auth = inject(Auth);
    effect(() => {
      const org = this.ws.org();
      // The project list belongs to the session org: wait for an org switch to land before concluding it is empty.
      if (org && org.id === auth.sessionOrg() && !this.ws.loading() && !this.ws.loadError() && !this.ws.projects().some((p) => p.organizationId === org.id)) untracked(() => void router.navigate(['/projects'], { queryParams: this.filters.params(), replaceUrl: true }));
    });
  }
}
