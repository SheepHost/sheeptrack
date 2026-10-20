import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { I18n } from '../core/i18n';
import { Button } from '../ui/button';
import { EmptyState } from '../ui/empty-state';

@Component({
  selector: 'st-not-found',
  imports: [EmptyState, Button, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<st-empty-state [title]="t('notfound.title')" [description]="t('notfound.text')"><a st-button variant="primary" routerLink="/overview">{{ t('nav.overview') }}</a></st-empty-state>`,
})
export class NotFound { protected readonly t = inject(I18n).t; }
