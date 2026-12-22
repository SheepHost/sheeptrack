import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { Params, RouterLink } from '@angular/router';
import { I18n } from '../../core/i18n';
import { Button, EmptyState } from '../../ui';

/** A page about one item (cohort, dashboard, flag, experiment) whose server answer is 404: deleted, or out of reach. Retrying would not help. */
@Component({
  selector: 'st-gone',
  imports: [Button, EmptyState, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<st-empty-state role="status" [title]="t('gone.title')" [description]="t('gone.text')"><a st-button variant="primary" [routerLink]="link()" [queryParams]="query()">{{ t('gone.back') }}</a></st-empty-state>`,
})
export class Gone {
  readonly link = input.required<string>();
  readonly query = input<Params>({});
  protected readonly t = inject(I18n).t;
}
