import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { I18n } from '../../core/i18n';
import { EmptyState } from '../../ui/empty-state';

/** Placeholder: replace the body, keep the page shell (`.page`, `.page-head`). */
@Component({
  selector: 'st-invitation-page',
  imports: [EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head"><h1>{{ t('invitation.title') }}</h1></div>
      <st-empty-state [title]="t('placeholder.title')" [description]="t('placeholder.text')" />
    </div>
  `,
})
export class InvitationPage {
  protected readonly t = inject(I18n).t;
  /** Route param `:token`. */
  readonly token = input.required<string>();
}
