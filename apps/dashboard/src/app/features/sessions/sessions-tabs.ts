import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal } from '@angular/core';
import { Router } from '@angular/router';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { SegmentedControl } from '../../ui';

/** "Sessions | Playlists" switch shared by the two pages of the Sessions section. */
@Component({
  selector: 'st-sessions-tabs',
  imports: [SegmentedControl],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<st-segmented [options]="options()" [value]="selected()" (valueChange)="go($event)" [label]="t('nav.sessions')" />`,
})
export class SessionsTabs {
  protected readonly t = inject(I18n).t;
  private readonly router = inject(Router);
  private readonly global = inject(GlobalFilters);
  readonly active = input.required<'list' | 'playlists'>();
  protected readonly options = computed(() => [{ value: 'list', label: this.t('nav.sessions') }, { value: 'playlists', label: this.t('playlists.title') }]);

  /** Segment shown: follows the page, and comes back to it when the navigation fails (e.g. a lazy chunk that does not load). */
  protected readonly selected = linkedSignal<string>(() => this.active());

  protected async go(v: string): Promise<void> {
    this.selected.set(v);
    if (v === this.active()) return;
    const ok = await this.router.navigate(v === 'list' ? ['/sessions'] : ['/sessions', 'playlists'], { queryParams: this.global.params() }).catch(() => false);
    if (!ok) this.selected.set(this.active());
  }
}
