import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { Capability } from '../../core/models';
import { deniedText } from '../observe/denied';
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
      } @else if (!ws.can('manage_project')) {
        <st-empty-state [title]="t('capability.title')" [description]="denied('manage_project')" />
      } @else if (project(); as p) {
        <!-- hidden, not destroyed: switching to the log must not drop an unsaved draft -->
        <st-consent-editor [projectId]="p" [hidden]="tab() !== 'banner'" />
        @if (tab() === 'log') {
          @if (ws.can('view_personal_data')) { <st-consent-log [projectId]="p" [canExport]="ws.can('export_data')" /> }
          @else { <st-empty-state [title]="t('capability.title')" [description]="denied('view_personal_data')" /> }
        }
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
  protected denied(cap: Capability): string { return deniedText(this.t, this.ws.restriction(), cap); }
  protected readonly tabs = computed(() => [{ value: 'banner', label: this.t('consent.tab.banner') }, { value: 'log', label: this.t('consent.tab.log') }]);
}
