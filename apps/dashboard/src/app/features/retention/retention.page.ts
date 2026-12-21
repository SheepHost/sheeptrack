import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, signal } from '@angular/core';
import { RetentionResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { Workspace } from '../../core/workspace';
import { Button, EmptyState, Select, SegmentedControl } from '../../ui';
import { persisted, runAnalysis } from '../analytics-shared/analysis';
import { personalDataGuard } from '../analytics-shared/personal-data';
import { SaveWidget } from '../analytics-shared/save-widget';
import { AnalysisState, EventInput, PropFilters } from '../analytics-shared/parts';
import { SeriesChart } from '../analytics-shared/series-chart';
import { DEFAULT_DRAFT, RetentionDraft, normalizeDraft, average, buildQuery, intensity } from './retention.logic';
import { Rgb, mixSrgb, parseCssColor, pickText } from './cell-color';
import { HelpLink } from '../help/help-link';
import { everReceived } from '../observe/ever-received';
import { NotInstalled } from '../observe/not-installed';
import { ProjectGate } from '../observe/project-gate';

/** Cohort retention matrix (FR-ADV retention): start/return events, day or week, heatmap cells. */
@Component({
  selector: 'st-retention-page',
  imports: [NotInstalled, ProjectGate, HelpLink, SaveWidget, Button, EmptyState, AnalysisState, EventInput, PropFilters, Select, SegmentedControl, SeriesChart],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page" style="--accent: var(--primary)">
      <div class="page-head"><h1>{{ t('nav.retention') }}</h1><st-help-link view="retention" />@if (ws.can('edit_dashboards')) { <button st-button variant="secondary" type="button" [disabled]="!query()" (click)="saveOpen.set(true)">{{ t('dashboards.addWidget') }}</button> }</div>
      <section class="card editor">
        <div class="form-row">
          <st-event-input [label]="t('retention.start')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().startEvent" (valueChange)="patch({ startEvent: $event })" />
          <st-event-input [label]="t('retention.return')" [placeholder]="t('funnels.eventPlaceholder')" [value]="draft().returnEvent" (valueChange)="patch({ returnEvent: $event })" />
          <div class="field"><span>{{ t('retention.period') }}</span>
            <st-segmented [options]="periodOptions()" [value]="draft().period" [label]="t('retention.period')" (valueChange)="patch({ period: $any($event) })" /></div>
          <st-select [options]="countOptions" [value]="'' + draft().periods" [label]="t('retention.periods')" (valueChange)="patch({ periods: +$event })" />
        </div>
        @if (pd.allowed()) { <details><summary>{{ t('retention.startFilters') }}</summary><st-prop-filters [value]="draft().startProperties" (valueChange)="patch({ startProperties: $event })" /></details> }
        @if (pdNotice(); as n) { <p class="muted small" role="status" data-test="personal-data-notice">{{ n }}</p> }
      </section>

      @if (received() === false) {
        <st-not-installed />
      } @else if (!query()) {
        <st-empty-state [title]="t('retention.needEvents')" [description]="t('retention.needEventsText')" [help]="'retention'" />
      } @else {
        <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="(res()?.cohorts?.length ?? 0) === 0" (retry)="a.reload()">
          @if (res(); as r) {
            <section class="card" [attr.aria-label]="t('retention.curve')">
              <h2>{{ t('retention.curve') }}</h2>
              <st-series-chart [label]="t('retention.curve')" [labels]="curveLabels()" [series]="[{ name: t('retention.average'), values: avgPct() }]" [loading]="a.loading()" [formatter]="pctFmt" />
            </section>
            <section class="card matrix" [attr.aria-label]="t('nav.retention')">
              <table>
                <caption class="sr-only">{{ t('nav.retention') }}</caption>
                <thead><tr><th scope="col">{{ t('retention.cohort') }}</th><th scope="col" class="num">{{ t('retention.size') }}</th>@for (l of labels(); track $index) { <th scope="col" class="num">{{ l }}</th> }</tr></thead>
                <tbody>
                  <!-- No tabindex on the average row: its tooltip only repeats what the cell already says in text (period from the column header, same
                       percentage), and unlike a cohort's, adds no count. Cohort cells are focusable because their tooltip carries the retained users. -->
                  <tr class="avg"><th scope="row">{{ t('retention.average') }}</th><td class="num"></td>@for (v of avg(); track $index) { <td [style]="cell(v)" class="num c" [attr.data-tip]="v === null ? null : tip(null, $index, v)">{{ v === null ? '' : pct(v, 0) }}</td> }</tr>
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
      }
      <st-save-widget [(open)]="saveOpen" type="retention" [params]="query()" [defaultTitle]="t('nav.retention')" />
    </div></st-project-gate>
  `,
  styles: [`
    .editor { display: grid; gap: var(--sp-3); } summary { cursor: pointer; min-height: var(--hit); display: flex; align-items: center; }
    .matrix { overflow-x: auto; padding: 0; } table { border-collapse: separate; border-spacing: 2px; width: 100%; font-size: var(--fs-13); }
    th, td { padding: var(--sp-2) var(--sp-3); text-align: right; white-space: nowrap; } th[scope=row] { text-align: left; position: sticky; left: 0; background: var(--surface); font-weight: 560; }
    /* The row headers stay pinned above the coloured cells that scroll under them (td.c is positioned for its tooltip, so it would paint over
       an un-indexed sticky cell); the shadow covers the 2px gaps on both sides. The tooltip (z-index 3, no stacking context on td.c) still wins. */
    th[scope=row] { z-index: 2; box-shadow: -2px 0 0 var(--surface), 2px 0 0 var(--surface); }
    thead th { color: var(--text-2); font-weight: 560; }
    thead th:first-child { position: sticky; left: 0; z-index: 2; background: var(--surface); text-align: left; box-shadow: -2px 0 0 var(--surface), 2px 0 0 var(--surface); }
    td.c { border-radius: 4px; min-width: 52px; position: relative; text-align: center; }
    td.c:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
    td.c[data-tip]::after { content: attr(data-tip); position: absolute; bottom: calc(100% + 4px); left: 50%; translate: -50% 0; z-index: 3; pointer-events: none; opacity: 0; transition: opacity 100ms linear;
      background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: var(--r-control); box-shadow: var(--elev-2); padding: var(--sp-1) var(--sp-2); white-space: nowrap; }
    td.c[data-tip]:hover::after, td.c[data-tip]:focus-visible::after { opacity: 1; }
    tr.avg th, tr.avg td { font-weight: 650; }
   
  `],
})
export class RetentionPage {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  private readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);

  protected readonly draft = persisted<RetentionDraft>('q', DEFAULT_DRAFT, undefined, normalizeDraft);
  protected readonly saveOpen = signal(false);
  protected readonly pct = inject(I18n).pct;
  protected readonly pctFmt = (v: number) => `${Math.round(v)}%`;
  protected readonly periodOptions = computed(() => [{ value: 'day', label: this.t('ana.period.day') }, { value: 'week', label: this.t('ana.period.week') }]);
  protected readonly countOptions = [4, 8, 12, 26].map((n) => ({ value: '' + n, label: '' + n }));

  /** Filters on the starting event need view_personal_data (custom roles): hidden and left out of the query without it. */
  protected readonly pd = personalDataGuard(this.ws, this.t);
  protected readonly query = computed(() => this.pd.apply(buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone))));
  protected readonly pdNotice = computed(() => this.pd.notice(buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone))));
  protected readonly a = runAnalysis<RetentionResult>('retention', (f) => this.pd.apply(buildQuery(this.draft(), f)));
  protected readonly res = this.a.data;
  protected readonly received = everReceived(() => !this.query() || this.res()?.cohorts?.length === 0);
  protected readonly labels = computed(() => Array.from({ length: (this.res()?.periods ?? 0) + 1 }, (_, k) => `${this.res()?.period === 'week' ? 'W' : 'D'}${k}`));
  protected readonly avg = computed(() => average(this.res()?.cohorts ?? [], this.labels().length));
  /** Columns no cohort has reached yet are unknown, not 0 %: the curve stops at the last known period instead of falling to zero. */
  private readonly known = computed(() => { const a = this.avg(); let n = a.length; while (n > 0 && a[n - 1] === null) n--; return n; });
  protected readonly avgPct = computed(() => this.avg().slice(0, this.known()).map((v) => (v ?? 0) * 100));
  protected readonly curveLabels = computed(() => this.labels().slice(0, this.known()));
  private readonly max = computed(() => Math.max(0, ...(this.res()?.cohorts ?? []).flatMap((c) => c.rates.map((v) => v ?? 0))));

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly settings = inject(Settings);
  /** Bumped when the OS colour scheme flips, so the colours read below follow a `system` theme. */
  private readonly scheme = signal(0);
  private unreadable = false;
  private cache: { key: string; p: { accent: Rgb; surface: Rgb; text: Rgb; onPrimary: Rgb; picked: Map<number, string> } } | null = null;
  /**
   * The colours the cell text is chosen from, as painted in the current theme; null when they cannot be read (not attached yet, unknown colour
   * syntax). Read from inside `.page`, where --accent is set. Not cached while null, and nothing schedules a retry: until the template runs
   * again (new data, a theme change, which is part of the key below) the cells use the fixed threshold of `textFor`.
   */
  private palette() {
    const key = `${this.scheme()}|${this.settings.value().theme}`; // also what makes the template re-run when the theme changes
    if (this.cache?.key === key) return this.cache.p;
    if (this.unreadable) return null; // already failed during this pass: not one DOM probe per cell (reset by the microtask below, i.e. for the next pass)
    const root = this.host.nativeElement.querySelector('.page') ?? this.host.nativeElement;
    const read = (v: string): Rgb | null => {
      try {
        const probe = document.createElement('span');
        probe.style.color = `var(${v})`;
        root.appendChild(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return parseCssColor(c);
      } catch { return null; }
    };
    const accent = read('--accent'), surface = read('--surface'), text = read('--text'), onPrimary = read('--on-primary');
    if (!accent || !surface || !text || !onPrimary) { this.cache = null; this.unreadable = true; queueMicrotask(() => (this.unreadable = false)); return null; }
    this.cache = { key, p: { accent, surface, text, onPrimary, picked: new Map() } };
    return this.cache.p;
  }

  constructor() {
    if (typeof matchMedia === 'function') {
      const mq = matchMedia('(prefers-color-scheme: dark)'), on = () => this.scheme.update((n) => n + 1);
      mq.addEventListener?.('change', on);
      inject(DestroyRef).onDestroy(() => mq.removeEventListener?.('change', on));
    }
  }

  /** Text colour for a cell painted with `a` % of the accent over the surface: whichever of text / on-primary contrasts more with that mix (pure black or white when neither reaches 4.5:1). */
  private textFor(a: number): string {
    const p = this.palette();
    if (!p) return a > 55 ? 'var(--on-primary)' : 'var(--text)'; // colours unreadable: the old fixed threshold
    let c = p.picked.get(a);
    if (!c) { c = pickText(mixSrgb(p.accent, p.surface, a), [{ css: 'var(--text)', rgb: p.text }, { css: 'var(--on-primary)', rgb: p.onPrimary }]); p.picked.set(a, c); }
    return c;
  }
  protected cell(v: number | null): string {
    if (v === null) return 'background: transparent';
    const a = intensity(v, this.max());
    return `background: color-mix(in srgb, var(--accent) ${a}%, var(--surface)); color: ${this.textFor(a)}`;
  }
  protected tip(c: { date: string; retained: (number | null)[] } | null, k: number, v: number): string {
    return `${this.labels()[k]}: ${this.pct(v)}${c ? ` (${this.i18n.number(c.retained[k] ?? 0)})` : ''}`;
  }
  protected patch(p: Partial<RetentionDraft>) { this.draft.update((d) => ({ ...d, ...p })); }
}
