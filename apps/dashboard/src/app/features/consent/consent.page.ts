import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { I18n } from '../../core/i18n';
import { SegmentedControl } from '../../ui';
import { EmptyState } from '../../ui/empty-state';
import { ConsentEditor } from './consent-editor';
import { ConsentLog } from './consent-log';
import { HelpLink } from '../help/help-link';

@Component({
  selector: 'st-consent-page',
  imports: [HelpLink, ConsentEditor, ConsentLog, EmptyState, SegmentedControl],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <div class="page-head">
        <h2>{{ t('consent.title') }}</h2><st-help-link view="consent" />
        <st-segmented [label]="t('consent.title')" [options]="tabs()" [(value)]="tab" />
      </div>
      @if (!ws.isAdmin()) {
        <st-empty-state [title]="t('org.adminOnly')" />
      } @else if (project(); as p) {
        <!-- hidden, not destroyed: switching to the log must not drop an unsaved draft -->
        <st-consent-editor [projectId]="p" [hidden]="tab() !== 'banner'" />
        @if (tab() === 'log') { <st-consent-log [projectId]="p" /> }
      } @else { <st-empty-state [title]="t('consent.noProject')" /> }
    </div>
  `,
})
export class ConsentPage {
  protected readonly t = inject(I18n).t;
  private readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  protected readonly project = computed(() => this.filters.value().project);
  protected readonly tab = signal('banner');
  protected readonly tabs = computed(() => [{ value: 'banner', label: this.t('consent.tab.banner') }, { value: 'log', label: this.t('consent.tab.log') }]);
}
