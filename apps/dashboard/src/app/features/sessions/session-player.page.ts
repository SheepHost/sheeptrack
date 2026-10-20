import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { I18n } from '../../core/i18n';
import { EmptyState } from '../../ui/empty-state';

/** Placeholder: replace the body, keep the page shell (`.page`, `.page-head`). */
@Component({
  selector: 'st-session-player-page',
  imports: [EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head"><h1>{{ t('sessions.player') + ' ' + id() }}</h1></div>
      <st-empty-state [title]="t('placeholder.title')" [description]="t('placeholder.text')" />
    </div>
  `,
})
export class SessionPlayerPage {
  protected readonly t = inject(I18n).t;
  /** Route param `:id` (bound by withComponentInputBinding). */
  readonly id = input.required<string>();
}
