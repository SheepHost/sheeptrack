import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { map } from 'rxjs';
import { PathsResult } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { SegmentedControl, Select, Table } from '../../ui';
import { oneOf, persisted, runAnalysis } from '../analytics-shared/analysis';
import { AnalysisState } from '../analytics-shared/parts';
import { AttributionView } from './attribution.view';
import { CorrelationView } from './correlation.view';
import { ActivityView } from './activity.view';
import { DEFAULT_PATHS, PATHS_TABS, PathsDraft, buildPathsQuery } from './paths.logic';
import { Sankey } from './sankey';
import { HelpLink } from '../help/help-link';
import { everReceived } from '../observe/ever-received';
import { NotInstalled } from '../observe/not-installed';
import { ProjectGate } from '../observe/project-gate';

/** User paths (Sankey) plus the acquisition/engagement sub-views: lifecycle, stickiness, correlation, attribution. */
@Component({
  selector: 'st-paths-page',
  imports: [NotInstalled, ProjectGate, HelpLink, AnalysisState, Sankey, SegmentedControl, Select, Table, ActivityView, CorrelationView, AttributionView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head"><h1>{{ t('nav.paths') }}</h1><st-help-link view="paths" /></div>
      <!-- Five sub-views do not fit a phone's width as segments: a menu there, the segmented control above 480px. -->
      <st-segmented [options]="tabs()" [value]="tab()" [label]="t('nav.paths')" (valueChange)="tab.set($event)" class="tabs wide" />
      <st-select class="tabs narrow" [options]="tabs()" [value]="tab()" [label]="t('nav.paths')" [hideLabel]="true" (valueChange)="tab.set($event)" />
      <p class="muted small hint">{{ t('paths.tabHint.' + tab()) }}</p>

      @switch (tab()) {
        @case ('lifecycle') { <st-activity-view kind="lifecycle" /> }
        @case ('stickiness') { <st-activity-view kind="stickiness" /> }
        @case ('correlation') { <st-correlation-view /> }
        @case ('attribution') { <st-attribution-view /> }
        @default {
          <section class="card editor">
            <div class="form-row">
              <label class="field grow"><span>{{ t('paths.start') }}</span><input class="f" [value]="draft().startPath" placeholder="/pricing" (input)="patch({ startPath: $any($event.target).value })" /></label>
              <label class="field grow"><span>{{ t('paths.end') }}</span><input class="f" [value]="draft().endPath" placeholder="/checkout" (input)="patch({ endPath: $any($event.target).value })" /></label>
              <st-select [options]="stepOptions" [value]="'' + draft().steps" [label]="t('paths.steps')" (valueChange)="patch({ steps: +$event })" />
              <st-select [options]="limitOptions" [value]="'' + draft().limit" [label]="t('paths.limit')" (valueChange)="patch({ limit: +$event })" />
            </div>
            <label class="field"><span>{{ t('paths.patterns') }}</span>
              <textarea class="f" rows="2" [value]="draft().patterns" [placeholder]="t('paths.patternsHint')" (input)="patch({ patterns: $any($event.target).value })"></textarea></label>
          </section>
          @if (received() === false) { <st-not-installed /> } @else {
          <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.nodes?.length ?? 0) === 0" (retry)="a.reload()">
            <section class="card">
              <p class="small muted">{{ t('paths.sessions', { n: i18n.number(res()?.sessions ?? 0) }) }}</p>
              <st-sankey [nodes]="res()?.nodes ?? []" [links]="res()?.links ?? []" [label]="t('nav.paths')" />
            </section>
            <div class="grid-2">
              <section class="card stack"><h2>{{ t('paths.entries') }}</h2><st-table [columns]="cols()" [rows]="res()?.entries ?? []" [caption]="t('paths.entries')" csvName="paths-entries" /></section>
              <section class="card stack"><h2>{{ t('paths.exits') }}</h2><st-table [columns]="cols()" [rows]="res()?.exits ?? []" [caption]="t('paths.exits')" csvName="paths-exits" /></section>
            </div>
          </st-analysis-state>
          }
        }
      }
    </div></st-project-gate>
  `,
  styles: [`.editor { display: grid; gap: var(--sp-3); } .grow { flex: 1 1 180px; } textarea.f { padding-block: var(--sp-2); resize: vertical; font-family: var(--font-mono); font-size: var(--fs-13); } .tabs { justify-self: start; max-width: 100%; } .narrow { display: none; } @media (max-width: 480px) { .wide { display: none; } .narrow { display: block; justify-self: stretch; } } .hint { margin-top: calc(-1 * var(--sp-2)); }`],
})
export class PathsPage {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  protected readonly tab = persisted<string>('tab', 'paths', undefined, (v) => oneOf(v, PATHS_TABS, 'paths'));
  protected readonly draft = persisted<PathsDraft>('q', DEFAULT_PATHS);
  protected readonly stepOptions = [2, 3, 4, 5, 6, 8, 10].map((n) => ({ value: '' + n, label: '' + n }));
  protected readonly limitOptions = [10, 20, 40, 80].map((n) => ({ value: '' + n, label: '' + n }));
  protected readonly tabs = computed(() => PATHS_TABS.map((v) => ({ value: v, label: this.t('paths.tab.' + v) })));
  protected readonly cols = computed(() => [{ key: 'path', label: this.t('paths.page'), wrap: 'anywhere' as const }, { key: 'sessions', label: this.t('ana.sessions'), num: true, value: (r: { sessions: number }) => this.i18n.number(r.sessions) }]);

  protected readonly a = runAnalysis<PathsResult>('paths', (f) => (this.tab() === 'paths' ? buildPathsQuery(this.draft(), f) : null));
  protected readonly res = this.a.data;
  protected readonly received = everReceived(() => !!this.res() && !this.res()!.nodes?.length);
  constructor() {
    // A palette command (or link) to another tab while this page is open only changes ?tab=: follow it.
    const fromUrl = toSignal(inject(ActivatedRoute).queryParamMap.pipe(map((q) => q.get('tab'))));
    effect(() => { const v = fromUrl(); if (v && (PATHS_TABS as readonly string[]).includes(v)) this.tab.set(v); });
  }

  protected patch(p: Partial<PathsDraft>) { this.draft.update((d) => ({ ...d, ...p })); }
}
