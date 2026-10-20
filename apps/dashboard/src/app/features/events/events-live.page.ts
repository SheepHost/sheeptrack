import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { I18n } from '../../core/i18n';
import { EmptyState } from '../../ui/empty-state';

/** Placeholder: replace the body, keep the page shell (`.page`, `.page-head`). */
@Component({
  selector: 'st-events-live-page',
  imports: [EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head"><h1>{{ t('events.live') }}</h1></div>
      <st-empty-state [title]="t('placeholder.title')" [description]="t('placeholder.text')" />
    </div>
  `,
})
export class EventsLivePage {
  protected readonly t = inject(I18n).t;
}
