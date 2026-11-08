import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { AnalyticsApi, RetentionResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, Select, SegmentedControl } from '../../ui';
import { analysis, pct, persisted } from '../analytics-shared/analysis';
import { SaveWidget } from '../analytics-shared/save-widget';
import { AnalysisState, EventInput, FORM_CSS, PropFilters } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';
import { DEFAULT_DRAFT, RetentionDraft, average, buildQuery, intensity } from './retention.logic';
import { HelpLink } from '../help/help-link';
import { ProjectGate } from '../observe/project-gate';

/** Cohort retention matrix (FR-ADV retention): start/return events, day or week, heatmap cells. */
@Component({
  selector: 'st-retention-page',
  imports: [ProjectGate, HelpLink, SaveWidget, Button, AnalysisState, EventInput, PropFilters, Select, SegmentedControl, SeriesChart],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page" style="--accent: var(--series-1)">
      <div class="page-head"><h1>{{ t('nav.retention') }}</h1><st-help-link view="retention" /><button st-button variant="secondary" type="button" (click)="saveOpen.set(true)">{{ t('dashboards.addWidget') }}</button></div>
      <section class="card editor">
        <div class="row">
          <st-event-input [label]="t('retention.start')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().startEvent" (valueChange)="patch({ startEvent: $event })" />
          <st-event-input [label]="t('retention.return')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().returnEvent" (valueChange)="patch({ returnEvent: $event })" />
          <div class="field"><span>{{ t('retention.period') }}</span>
            <st-segmented [options]="periodOptions()" [value]="draft().period" [label]="t('retention.period')" (valueChange)="patch({ period: $any($event) })" /></div>
          <st-select [options]="countOptions" [value]="'' + draft().periods" [label]="t('retention.periods')" (valueChange)="patch({ periods: +$event })" />
        </div>
        <details><summary>{{ t('retention.startFilters') }}</summary><st-prop-filters [value]="draft().startProperties" (valueChange)="patch({ startProperties: $event })" /></details>
      </section>

      <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.cohorts?.length ?? 0) === 0" (retry)="a.reload()">
        @if (res(); as r) {
          <section class="card" [attr.aria-label]="t('retention.curve')">
            <h2>{{ t('retention.curve') }}</h2>
            <st-series-chart [label]="t('retention.curve')" [labels]="labels()" [series]="[{ name: t('retention.average'), values: avgPct() }]" [loading]="a.loading()" [accent]="1" [formatter]="pctFmt" />
          </section>
          <section class="card matrix" [attr.aria-label]="t('nav.retention')">
            <table>
              <caption class="sr-only">{{ t('nav.retention') }}</caption>
              <thead><tr><th scope="col">{{ t('retention.cohort') }}</th><th scope="col" class="num">{{ t('retention.size') }}</th>@for (l of labels(); track $index) { <th scope="col" class="num">{{ l }}</th> }</tr></thead>
              <tbody>
                <tr class="avg"><th scope="row">{{ t('retention.average') }}</th><td class="num"></td>@for (v of avg(); track $index) { <td [style]="cell(v)" class="num c" [attr.tabindex]="v === null ? null : 0" [attr.data-tip]="v === null ? null : tip(null, $index, v)">{{ v === null ? '' : pct(v, 0) }}</td> }</tr>
                @for (c of r.cohorts; track c.date) {
                  <tr><th scope="row">{{ c.date }}</th><td class="num">{{ i18n.number(c.size) }}</td>
                    @for (v of c.rates; track $index) { <td [style]="cell(v)" class="num c" [attr.tabindex]="v === null ? null : 0" [attr.data-tip]="v === null ? null : tip(c, $index, v)">{{ v === null ? '' : pct(v, 0) }}</td> }
                  </tr>
                }
              </tbody>
            </table>
          </section>
        }
      </st-analysis-state>
      <st-save-widget [(open)]="saveOpen" type="retention" [params]="req()?.q ?? null" [defaultTitle]="t('nav.retention')" />
    </div></st-project-gate>
  `,
  styles: [`:host { display: block; min-width: 0; } .page > * { min-width: 0; } 
    .editor { display: grid; gap: var(--sp-3); } summary { cursor: pointer; min-height: var(--hit); display: flex; align-items: center; }
    .matrix { overflow-x: auto; padding: 0; } table { border-collapse: separate; border-spacing: 2px; width: 100%; font-size: var(--fs-13); }
    th, td { padding: var(--sp-2) var(--sp-3); text-align: right; white-space: nowrap; } th[scope=row] { text-align: left; position: sticky; left: 0; background: var(--surface); font-weight: 560; }
    thead th { color: var(--text-2); font-weight: 560; }
    td.c { border-radius: 4px; min-width: 52px; position: relative; text-align: center; }
    td.c:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    td.c[data-tip]::after { content: attr(data-tip); position: absolute; bottom: calc(100% + 4px); left: 50%; translate: -50% 0; z-index: 3; pointer-events: none; opacity: 0; transition: opacity 100ms linear;
      background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--r-control); box-shadow: var(--elev-2); padding: var(--sp-1) var(--sp-2); white-space: nowrap; }
    td.c[data-tip]:hover::after, td.c[data-tip]:focus-visible::after { opacity: 1; }
    tr.avg th, tr.avg td { font-weight: 650; }
    ${FORM_CSS}
  `],
})
export class RetentionPage {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  private readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);

  protected readonly draft = persisted<RetentionDraft>('q', DEFAULT_DRAFT);
  protected readonly saveOpen = signal(false);
  protected readonly pct = pct;
  protected readonly pctFmt = (v: number) => `${Math.round(v)}%`;
  protected readonly periodOptions = computed(() => [{ value: 'day', label: this.t('ana.period.day') }, { value: 'week', label: this.t('ana.period.week') }]);
  protected readonly countOptions = [4, 8, 12, 26].map((n) => ({ value: '' + n, label: '' + n }));

  protected readonly req = computed(() => { const p = this.ws.project()?.id, q = buildQuery(this.draft(), toQueryFilters(this.filters.value())); return p && q ? { p, q } : null; });
  protected readonly a = analysis(this.req, (r) => this.api.run<RetentionResult>(r.p, 'retention', r.q));
  protected readonly res = this.a.data;
  protected readonly labels = computed(() => Array.from({ length: (this.res()?.periods ?? 0) + 1 }, (_, k) => `${this.res()?.period === 'week' ? 'W' : 'D'}${k}`));
  protected readonly avg = computed(() => average(this.res()?.cohorts ?? [], this.labels().length));
  protected readonly avgPct = computed(() => this.avg().map((v) => (v ?? 0) * 100));
  private readonly max = computed(() => Math.max(0, ...(this.res()?.cohorts ?? []).flatMap((c) => c.rates.map((v) => v ?? 0))));

  protected cell(v: number | null): string {
    if (v === null) return 'background: transparent';
    const a = intensity(v, this.max());
    return `background: color-mix(in srgb, var(--accent) ${a}%, var(--surface)); color: ${a > 55 ? 'var(--on-primary)' : 'var(--text)'}`;
  }
  protected tip(c: { date: string; retained: (number | null)[] } | null, k: number, v: number): string {
    return `${this.labels()[k]}: ${pct(v)}${c ? ` (${this.i18n.number(c.retained[k] ?? 0)})` : ''}`;
  }
  protected patch(p: Partial<RetentionDraft>) { this.draft.update((d) => ({ ...d, ...p })); }
}
