import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { LoadError } from '../observe/load-error';
import { Button, EmptyState } from '../../ui';

/**
 * Shared empty state of the settings tabs: settings belong to a project, so say which one is missing and where to get one.
 * When the organizations / projects could not be loaded, the list is unknown, not empty: show the error and a retry instead.
 */
@Component({
  selector: 'st-settings-no-project',
  imports: [Button, EmptyState, LoadError, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (ws.loadError()) { <st-load-error (retry)="ws.refresh()" /> }
    @else { <st-empty-state [title]="t('settings.noProject')" [description]="t('settings.noProjectHint')" [help]="'prise-en-main'"><a st-button variant="primary" routerLink="/projects" [queryParams]="filters.params()">{{ t('nav.projects') }}</a></st-empty-state> }
  `,
})
export class SettingsNoProject {
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
}
