import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { AnalyticsApi, FunnelResult, Money, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { deniedText } from '../observe/denied';
import { personalDataGuard } from '../analytics-shared/personal-data';
import { ListFilter } from 'lucide-angular';
import { Button, EmptyState, Icon, IconButton, Select, SegmentedControl, Skeleton, Stat, Table } from '../../ui';
import { analysis, persisted, runAnalysis } from '../analytics-shared/analysis';
import { SaveWidget } from '../analytics-shared/save-widget';
import { AnalysisState, EventInput, PropFilters } from '../analytics-shared/parts';
import { DEFAULT_DRAFT, FunnelDraft, normalizeDraft, StepDraft, WindowUnit, barRows, buildQuery, droppedBody, stepUrl, withStepUrl, clampWindow, maxWindow, moveOpen } from './funnels.logic';
import { FunnelStarter } from './funnel-starter';
import { eventLabel, groupLabel } from '../analytics-shared/parts';
import { DropErrorsView } from './drop-errors';
import { HelpLink } from '../help/help-link';
import { ProjectGate } from '../observe/project-gate';
import { patchAt, removeAt, toggleIn } from '../../core/list';
import { MoneyList } from '../revenue/money';
import { RevenueInvite } from '../revenue/revenue-invite';
import { moneyText } from '../revenue/revenue.logic';

/** Funnel builder (FR-ADV funnels): 2-10 steps, window, strict/loose order, optional steps, breakdown, period comparison, drop-off drill-down. */
@Component({
  selector: 'st-funnels-page',
  imports: [FunnelStarter, ProjectGate, HelpLink, SaveWidget, AnalysisState, EventInput, PropFilters, Button, EmptyState, Icon, IconButton, Select, SegmentedControl, Stat, Table, RouterLink, Skeleton, NgTemplateOutlet, MoneyList, RevenueInvite, DropErrorsView],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head"><h1>{{ t('nav.funnels') }}</h1><st-help-link view="funnels" />@if (ws.can('edit_dashboards')) { <button st-button variant="secondary" type="button" [disabled]="!query()" (click)="saveOpen.set(true)">{{ t('dashboards.addWidget') }}</button> }</div>

      <section class="card editor" [attr.aria-label]="t('funnels.steps')">
        <ol class="steps">
          @for (s of draft().steps; track $index; let i = $index) {
            <li>
              <div class="srow">
                <span class="n num">{{ i + 1 }}</span>
                <st-event-input [label]="t('funnels.step', { n: i + 1 })" [hideLabel]="true" [placeholder]="t('funnels.eventPlaceholder')" [value]="s.event" (valueChange)="patchStep(i, { event: $event })" />
                @if (s.event === '$pageview' && pd.allowed()) {
                  <input class="f url" [value]="stepUrl(s)" [attr.aria-label]="t('funnels.stepUrl', { n: i + 1 })" [placeholder]="t('funnels.stepUrlHint')"
                    (input)="patchStep(i, { properties: withStepUrl(s, $any($event.target).value).properties })" />
                }
                @if (i > 0 && i < draft().steps.length - 1) {
                  <label class="chk" [title]="t('funnels.optionalHint')"><input type="checkbox" [checked]="!!s.optional" (change)="patchStep(i, { optional: $any($event.target).checked })" />{{ t('funnels.optional') }}</label>
                }
                <div class="actions">
                  @if (pd.allowed()) { <button st-button variant="secondary" size="sm" type="button" (click)="toggleFilters(i)" [attr.aria-expanded]="open().has(i)"><st-icon [icon]="filterIcon" [size]="16" />{{ t('ana.filters') }}{{ s.properties?.length ? ' (' + s.properties!.length + ')' : '' }}</button> }
                  <st-icon-button icon="up" [label]="t('ana.moveUp')" [disabled]="i === 0" (pressed)="move(i, -1)" />
                  <st-icon-button icon="down" [label]="t('ana.moveDown')" [disabled]="i === draft().steps.length - 1" (pressed)="move(i, 1)" />
                  <st-icon-button icon="remove" [label]="t('ana.remove')" [disabled]="draft().steps.length <= 2" (pressed)="removeStep(i)" />
                </div>
              </div>
              @if (open().has(i) && pd.allowed()) { <div class="sfilters"><st-prop-filters [value]="s.properties ?? []" (valueChange)="patchStep(i, { properties: $event })" /></div> }
            </li>
          }
        </ol>
        <button st-button variant="secondary" size="sm" type="button" [disabled]="draft().steps.length >= 10" (click)="addStep()">{{ t('funnels.addStep') }}</button>

        <details class="more" [open]="!!draft().breakdown || draft().compare">
          <summary><span>{{ t('funnels.options') }}</span> <span class="muted small">{{ optsSummary() }}</span></summary>
        <div class="form-row opts">
          <div class="field"><span>{{ t('funnels.window') }}</span>
            <div class="win"><input class="f num" type="number" min="1" [max]="maxWindow(draft().windowUnit)" [value]="draft().windowValue" [attr.aria-label]="t('funnels.window')" (input)="setWindow(+$any($event.target).value, draft().windowUnit)" (change)="$any($event.target).value = draft().windowValue" />
              <st-select [options]="units()" [value]="draft().windowUnit" [label]="t('funnels.window')" [hideLabel]="true" (valueChange)="setWindow(draft().windowValue, $any($event))" /></div></div>
          <div class="field"><span>{{ t('funnels.order') }}</span>
            <st-segmented [options]="orders()" [value]="draft().order" [label]="t('funnels.order')" (valueChange)="patch({ order: $any($event) })" /></div>
          @if (pd.allowed()) { <st-event-input class="bd" source="props" [label]="t('funnels.breakdown')" [placeholder]="t('funnels.breakdownHint')" [value]="draft().breakdown" (valueChange)="patch({ breakdown: $event })" /> }
          <label class="chk"><input type="checkbox" [checked]="draft().compare" (change)="patch({ compare: $any($event.target).checked })" />{{ t('funnels.compare') }}</label>
        </div>
        <p class="muted small rule">{{ t('funnels.windowRule.' + draft().order) }}</p>
        </details>
        @if (pdNotice(); as n) { <p class="muted small" role="status" data-test="personal-data-notice">{{ n }}</p> }
      </section>

      @if (!query()) {
        <st-empty-state [title]="t('funnels.needSteps')" [description]="t('funnels.needStepsText')" [help]="'entonnoirs'"><st-funnel-starter (chosen)="start($event)" /></st-empty-state>
      } @else {
        <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!res()" [empty]="!!g() && g()!.steps[0].count === 0" [emptyTitle]="t('funnels.noData')" [emptyText]="t('funnels.noDataText')" (retry)="a.reload()">
          @if (g(); as grp) {
            <!-- above the figures: with a breakdown, they are those of the group chosen here -->
            @if ((res()?.groups?.length ?? 0) > 1) {
              <div class="card groups">
                <h2>{{ t('funnels.breakdown') }}</h2>
                <st-segmented [options]="groupOptions()" [value]="'' + group()" [label]="t('funnels.breakdown')" (valueChange)="group.set(+$event)" />
              </div>
            }
            <div class="stats">
              <st-stat [label]="t('funnels.entered')" [value]="grp.steps[0].count" />
              <st-stat [label]="t('funnels.converted')" [value]="grp.steps[grp.steps.length - 1].count" />
              <st-stat [label]="t('funnels.conversion')" [value]="round(grp.conversionRate * 100)" [suffix]="i18n.pctSign()" [delta]="delta()" />
              <div class="med"><span class="small muted">{{ t('funnels.median') }}</span><span class="v num">{{ dur(grp.medianConversionSeconds) }}</span></div>
              @if (grp.revenue; as r) {
                <div class="med" data-test="funnel-revenue"><span class="small muted">{{ t('funnels.revenue') }}</span><span class="v num" [class.many]="r.amounts.length > 1"><st-money [amounts]="r.amounts" [round]="true" /></span>
                  <span class="small muted num">{{ t('funnels.buyers', { n: fmt(r.buyers) }) }}</span></div>
              }
            </div>
            @if (grp.revenue) { <p class="small muted under">{{ t('funnels.revenueRule') }}</p> } @else { <st-revenue-invite class="card-gap" /> }

            <section class="card" [attr.aria-label]="t('nav.funnels')">
              <ul class="bars">
                @for (r of rows(); track r.index) {
                  <li>
                    <button type="button" class="bar" [class.sel]="selected() === r.index" [disabled]="!r.selectable" (click)="select(r.index)" [attr.aria-pressed]="selected() === r.index"
                      [attr.aria-label]="eventLabel(t, r.event) + ': ' + fmt(r.count) + ', ' + pct(r.fromFirst)">
                      <span class="lbl"><span class="num idx">{{ r.index }}</span>{{ eventLabel(t, r.event) }}@if (r.optional) { <em class="muted small"> {{ t('funnels.optional') }}</em> }</span>
                      <span class="track">
                        @if (r.index > 1) { <span class="lost" [style.width.%]="r.prevWidth * 100"></span> }
                        <span class="fill" [style.transform]="'scaleX(' + r.width + ')'"></span>
                        @if (r.ghost !== null) { <span class="pmark" [style.left.%]="r.ghost * 100" [title]="t('funnels.prevPeriod')"></span> }
                      </span>
                      <span class="val num"><b>{{ fmt(r.count) }}</b> <span class="muted">{{ pct(r.fromFirst) }}</span></span>
                    </button>
                    @if (r.selectable) {
                      <p class="small muted drop num">−{{ fmt(r.dropped) }} ({{ pct(r.fromPrev === null ? null : 1 - r.fromPrev) }}) · {{ dur(r.median) }}</p>
                    }
                  </li>
                }
              </ul>
              <p class="small muted">{{ t('funnels.clickHint') }}</p>
            </section>

            @if ((res()?.groups?.length ?? 0) > 1) {
              <st-table [columns]="groupCols()" [rows]="groupRows()" [stack]="!!g()?.revenue" [caption]="t('funnels.breakdown')" csvName="funnel-breakdown">
                <ng-template #stCell let-row let-col="col">@if (col.key === 'revenue') { <st-money [amounts]="row.amounts" /> } @else { {{ row[col.key] }} }</ng-template>
              </st-table>
            }
          }
        </st-analysis-state>

        @if (selected(); as s) {
          <section class="card" [attr.aria-label]="t('funnels.dropped')">
            @if (!ws.can('view_personal_data')) {
              <div class="page-head"><h2>{{ t('funnels.droppedTitle') }}</h2></div>
              <ng-container [ngTemplateOutlet]="trouble" />
              <p class="muted" role="status" data-test="capability-notice">{{ droppedDenied() }}</p>
            } @else {
            <div class="page-head"><h2>{{ t('funnels.dropped', { n: fmt(d.data()?.total ?? 0), s }) }}</h2></div>
            <ng-container [ngTemplateOutlet]="trouble" />
            <st-analysis-state [loading]="d.loading()" [error]="d.error()" [hasData]="!!d.data()" [empty]="d.data()?.users?.length === 0" (retry)="d.reload()">
              <st-table [columns]="dropCols()" [rows]="d.data()?.users ?? []" [caption]="t('funnels.dropped', { n: d.data()?.total ?? 0, s })" csvName="funnel-dropped">
                <ng-template #stCell let-row let-col="col">
                  @if (col.key === 'sessionId') {
                    @if (row.sessionId) { <a [routerLink]="['/sessions', row.sessionId]" [queryParams]="filters.params()">{{ t('funnels.openSession') }}</a> } @else { <span class="muted">-</span> }
                  } @else if (col.key === 'lastEventAt') { {{ i18n.date(row.lastEventAt) }} } @else { {{ row[col.key] }} }
                </ng-template>
              </st-table>
              @if ((d.data()?.users?.length ?? 0) < (d.data()?.total ?? 0)) {
                <button st-button variant="secondary" type="button" (click)="more()">{{ t('ana.loadMore') }}</button>
              }
            </st-analysis-state>
            }
            <ng-template #trouble>
              @if (e.error(); as msg) { <p class="small muted trouble" role="status">{{ t('funnels.trouble.failed') }} {{ msg }} <button st-button size="sm" type="button" (click)="e.reload()">{{ t('ana.retry') }}</button></p> }
              @else if (e.loading()) { <st-skeleton class="trouble" [loading]="true" [lines]="2" /> }
              @else { <st-drop-errors [data]="e.data()" /> }
            </ng-template>
          </section>
        }
      }
      <st-save-widget [(open)]="saveOpen" type="funnel" [params]="query()" [defaultTitle]="t('nav.funnels')" />
    </div></st-project-gate>
  `,
  styles: [`
    .page { --accent: var(--primary); }
    .editor { display: grid; gap: var(--sp-5); } .editor > button { justify-self: start; }
    .steps { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-4); }
    /* Fixed tracks: number, event, actions. Every step's event field has the same width and the actions line up from step to step;
       the page URL and "Optional" go on their own lines under the event. Phones: the actions get their own line too. */
    .srow { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; gap: var(--sp-2); align-items: center; }
    .srow > .n, .srow st-event-input { grid-row: 1; } .srow st-event-input { grid-column: 2; }
    .srow .actions { grid-column: 3; grid-row: 1; flex-wrap: nowrap; align-items: center; }
    .srow .url, .srow .chk { grid-column: 2 / -1; }
    @media (max-width: 640px) { .srow .actions { grid-column: 2 / -1; grid-row: auto; flex-wrap: wrap; } .srow .actions > * { flex-shrink: 0; } }
    .n { display: grid; place-items: center; width: 24px; height: 24px; border-radius: 50%; background: var(--primary-tint); color: var(--primary-text); font-size: var(--fs-13); font-weight: 600; flex: none; }
    .sfilters { padding: var(--sp-2) 0 var(--sp-2) 32px; }
    .opts { gap: var(--sp-4); }
    .win { display: flex; gap: var(--sp-2); } .win .f { width: 84px; text-align: center; } .bd { flex: 1 1 200px; }
    .srow .url { width: 100%; }
    .more summary { cursor: pointer; display: flex; align-items: center; gap: var(--sp-2); min-height: var(--hit); font-weight: 560; }
    .more .opts { padding-top: var(--sp-3); } .rule { margin: var(--sp-3) 0 0; }
    .stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: var(--sp-4); }
    .stats > * { background: var(--surface); border-radius: var(--r-card); box-shadow: var(--elev-1); padding: var(--sp-4); align-content: start; }
    .med { display: grid; gap: var(--sp-1); } .med .v { font-size: var(--fs-28); line-height: var(--lh-28); font-weight: 650; letter-spacing: var(--track-28); }
    .med .v.many { font-size: var(--fs-17); line-height: var(--lh-17); letter-spacing: var(--track-17); } .under { margin: var(--sp-2) 0 0; }
    .trouble { display: block; margin: 0 0 var(--sp-4); }
    .groups { display: grid; gap: var(--sp-3); overflow-x: auto; }
    .bars { list-style: none; margin: 0 0 var(--sp-3); padding: 0; display: grid; gap: var(--sp-3); }
    .bar { all: unset; box-sizing: border-box; display: grid; grid-template-columns: minmax(80px, 200px) 1fr minmax(96px, auto); gap: var(--sp-3); align-items: center; width: 100%; min-height: var(--hit); cursor: pointer; border-radius: var(--r-control); padding: var(--sp-1) var(--sp-2); }
    .bar:disabled { cursor: default; } .bar:focus-visible { outline: 2px solid var(--focus); }
    .bar:not(:disabled):hover { background: var(--surface-2); } .bar.sel { background: var(--surface-2); box-shadow: inset 2px 0 0 var(--accent); }
    .lbl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .idx { color: var(--text-2); margin-right: var(--sp-2); }
    .track { position: relative; height: 24px; }
    .fill, .lost { position: absolute; inset: 0 auto 0 0; border-radius: 0 4px 4px 0; }
    /* Only transform and opacity are animated (motion.css): the bar scales, the hatched "lost" area is sized (scaling would squash its hatching and dashed border) and does not animate. */
    .fill { width: 100%; transform-origin: left; transition: transform var(--dur-standard) var(--ease); }
    .fill { background: var(--accent); }
    .lost { background: repeating-linear-gradient(135deg, color-mix(in srgb, var(--accent) 35%, transparent) 0 3px, transparent 3px 7px); border: 1px dashed color-mix(in srgb, var(--accent) 55%, transparent); border-left: 0; }
    .pmark { position: absolute; top: -3px; bottom: -3px; width: 2px; background: var(--text); opacity: .7; }
    .val { text-align: right; display: flex; justify-content: flex-end; gap: var(--sp-2); } .drop { margin: 0; padding-left: calc(200px + var(--sp-2) + var(--sp-3)); }
    @media (max-width: 640px) { .bar { grid-template-columns: 1fr auto; } .track { grid-column: 1 / -1; grid-row: 2; } .drop { padding-left: var(--sp-2); } }
   
  `],
})
export class FunnelsPage {
  protected readonly t = inject(I18n).t;
  protected readonly filterIcon = ListFilter;
  protected readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);

  protected readonly draft = persisted<FunnelDraft>('q', DEFAULT_DRAFT, 'funnels', normalizeDraft);
  protected readonly open = signal(new Set<number>());
  protected readonly group = signal(0);
  protected readonly saveOpen = signal(false);
  protected readonly selected = signal<number | null>(null);
  protected readonly dropLimit = signal(50);
  protected readonly pct = inject(I18n).pct;
  protected readonly maxWindow = maxWindow;
  protected readonly stepUrl = stepUrl;
  protected readonly withStepUrl = withStepUrl;
  /** Folded options stay readable: "14 days · strict · by country · compared". */
  protected readonly optsSummary = computed(() => {
    const d = this.draft();
    return [`${this.i18n.number(d.windowValue)} ${this.t('funnels.unit.' + d.windowUnit + (d.windowValue === 1 ? '.one' : ''))}`, this.t(d.order === 'strict' ? 'funnels.strict' : 'funnels.loose'),
      ...(d.breakdown && this.pd.allowed() ? [this.t('funnels.by', { p: d.breakdown })] : []), ...(d.compare ? [this.t('funnels.compared')] : [])].join(' · ');
  });
  protected readonly eventLabel = eventLabel;
  protected readonly dur = inject(I18n).duration;
  protected readonly round = (n: number) => Math.round(n * 10) / 10;
  protected fmt = (n: number) => this.i18n.number(n);

  protected readonly units = computed(() => (['minute', 'hour', 'day'] as WindowUnit[]).map((u) => ({ value: u, label: this.t('funnels.unit.' + u) })));
  protected readonly orders = computed(() => [{ value: 'strict', label: this.t('funnels.strict') }, { value: 'loose', label: this.t('funnels.loose') }]);

  /** Breakdown, step URL and property filters need view_personal_data (custom roles): hidden and left out of the query without it. */
  protected readonly pd = personalDataGuard(this.ws, this.t);
  protected readonly query = computed(() => this.pd.apply(buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone))));
  protected readonly pdNotice = computed(() => this.pd.notice(buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone))));
  protected readonly a = runAnalysis<FunnelResult>('funnel', (f) => this.pd.apply(buildQuery(this.draft(), f)));
  protected readonly res = this.a.data;
  protected readonly g = computed(() => this.res()?.groups[this.group()] ?? this.res()?.groups[0] ?? null);
  private readonly prev = computed(() => { const r = this.res(), g = this.g(); return r?.previous?.groups.find((x) => x.breakdown === g?.breakdown) ?? (g?.breakdown === undefined ? r?.previous?.groups[0] : undefined); });
  protected readonly rows = computed(() => { const g = this.g(); return g ? barRows(g, this.prev()) : []; });
  protected readonly delta = computed(() => { const g = this.g(), p = this.prev(); return g && p && p.conversionRate > 0 ? Math.round(((g.conversionRate - p.conversionRate) / p.conversionRate) * 100) : null; });
  protected readonly groupOptions = computed(() => (this.res()?.groups ?? []).map((x, i) => ({ value: '' + i, label: groupLabel(this.t, x.breakdown) })));
  protected readonly groupCols = computed(() => [
    { key: 'name', label: (this.pd.allowed() && this.draft().breakdown) || this.t('funnels.breakdown'), wrap: 'anywhere' as const }, { key: 'entered', label: this.t('funnels.entered'), num: true },
    { key: 'converted', label: this.t('funnels.converted'), num: true }, { key: 'rate', label: this.t('funnels.conversion'), num: true }, { key: 'median', label: this.t('funnels.median'), num: true },
    ...(this.g()?.revenue ? [{ key: 'buyers', label: this.t('overview.buyers'), num: true }, { key: 'revenue', label: this.t('funnels.revenue'), num: true, value: (r: { amounts: Money[] }) => moneyText(r.amounts, this.i18n.money) }] : []),
  ]);
  protected readonly groupRows = computed(() => (this.res()?.groups ?? []).map((x) => ({ name: groupLabel(this.t, x.breakdown), entered: x.steps[0].count, converted: x.steps.at(-1)!.count, rate: this.pct(x.conversionRate), median: this.dur(x.medianConversionSeconds), buyers: x.revenue?.buyers ?? 0, amounts: x.revenue?.amounts ?? [] })));

  // Not a computed: read again on reload, so a "last hour" range starts from the current time.
  private readonly dreq = () => {
    const p = this.ws.project()?.id, q = buildQuery(this.draft(), toQueryFilters(this.filters.value(), this.ws.project()?.timezone)), s = this.selected();
    const body = q && s ? droppedBody(q, s, this.dropLimit(), this.g()) : null;
    return p && body && this.ws.can('view_personal_data') ? { p, body } : null;
  };
  /** Who dropped out is personal data: a custom role without view_personal_data sees the counts only. */
  protected readonly droppedDenied = computed(() => deniedText(this.t, this.ws.restriction(), 'view_personal_data'));
  protected readonly d = analysis(this.dreq, (r) => this.api.dropped(r.p, r.body), 0);
  /** What they met: counts only, so also without view_personal_data (its breakdown and property filters are then left out, as in the bars). */
  protected readonly e = analysis(() => {
    const p = this.ws.project()?.id, q = this.query(), s = this.selected(), body = q && s ? droppedBody(q, s, 0, this.g()) : null;
    if (!p || !body) return null;
    const { limit: _, ...rest } = body;
    return { p, body: rest };
  }, (r) => this.api.dropErrors(r.p, r.body), 0);
  protected readonly dropCols = computed(() => [{ key: 'distinctId', label: this.t('funnels.user'), wrap: 'anywhere' as const }, { key: 'lastEventAt', label: this.t('funnels.lastEvent') }, { key: 'sessionId', label: this.t('funnels.session') }]);

  protected patch(p: Partial<FunnelDraft>) { this.draft.update((d) => ({ ...d, ...p })); this.selected.set(null); if ('breakdown' in p) this.group.set(0); }
  protected patchStep(i: number, p: Partial<StepDraft>) { this.draft.update((d) => ({ ...d, steps: patchAt(d.steps, i, p) })); this.selected.set(null); }
  protected setWindow(v: number, windowUnit: WindowUnit) { this.patch({ windowValue: clampWindow(v, windowUnit), windowUnit }); }
  protected start(events: string[]) { this.patch({ steps: events.map((event) => ({ event })) }); this.open.set(new Set()); }
  protected addStep() { this.draft.update((d) => ({ ...d, steps: [...d.steps, { event: '' }] })); }
  protected removeStep(i: number) { this.draft.update((d) => ({ ...d, steps: removeAt(d.steps, i) })); this.open.update((o) => moveOpen(o, (j) => (j === i ? null : j > i ? j - 1 : j))); this.selected.set(null); }
  protected move(i: number, by: number) {
    this.draft.update((d) => { const s = [...d.steps]; [s[i], s[i + by]] = [s[i + by], s[i]]; return { ...d, steps: s }; });
    this.open.update((o) => moveOpen(o, (j) => (j === i ? i + by : j === i + by ? i : j))); // an open filter panel follows its step
    this.selected.set(null);
  }
  protected toggleFilters(i: number) { this.open.update((o) => toggleIn(o, i)); }
  protected select(i: number) { this.selected.update((s) => (s === i ? null : i)); this.dropLimit.set(50); }
  protected more() { this.dropLimit.update((n) => n + 100); }
}
