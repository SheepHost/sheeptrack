import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Observable, catchError, firstValueFrom, from, map, mergeMap, of, toArray } from 'rxjs';
import { AnalyticsApi, Annotation, Widget, WidgetResult, toQueryFilters } from '../../core/api-analytics';
import { GlobalFilters, localDay } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { BackLink, Button, ConfirmSheet, DetailHead, IconButton, Toasts } from '../../ui';
import { analysis, dayLabel, failureText } from '../analytics-shared/analysis';
import { personalDataUse, roleNotice } from '../analytics-shared/personal-data';

import { dayInZone, dayStartIso } from '../insights/insights.logic';
import { Gone } from '../analytics-shared/gone';
import { leaveOnProjectChange } from '../analytics-shared/leave';
import { AnalysisState } from '../analytics-shared/parts';
import { moveItem, widgetQuery, widgetRoute, withToolbar } from './widget.logic';
import { ReportSchedules } from './report-schedules';
import { WidgetView } from './widget-view';
import { patchAt, removeAt } from '../../core/list';

/** One dashboard: grid of saved widgets (rename, resize, reorder, remove, reopen in its view) and chart annotations. */
/** A widget's failure: a refusal of the member's custom role on personal data (role changed since the page loaded) reads like the local check. */
function refusalOf(t: I18n['t'], e: unknown): Pick<WidgetResult, 'error' | 'denied'> {
  const body = (e as { status?: number; error?: { error?: string; capability?: string; reason?: string } }).error;
  if ((e as { status?: number }).status === 403 && body?.error === 'capability_required' && body.capability === 'view_personal_data')
    return { denied: body.reason === 'breakdown' || body.reason === 'cohort' ? body.reason : 'property_filter' };
  return { error: failureText(t, e) };
}

@Component({
  selector: 'st-dashboard-page',
  imports: [AnalysisState, BackLink, Button, ConfirmSheet, DetailHead, Gone, IconButton, ReportSchedules, WidgetView, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <st-back-link link="/dashboards" [query]="filters.params()" [label]="t('nav.dashboards')" />
      @if (d.missing()) { <st-gone link="/dashboards" [query]="filters.params()" /> } @else {
      <st-detail-head>
        <!-- the name is the title and can be edited in place: it reads as the h1 until hovered or focused -->
        <input dh-title class="title" maxlength="100" [value]="name()" [attr.aria-label]="t('ana.name')" [readOnly]="!ws.can('edit_dashboards')" (input)="typeName($any($event.target).value)" (blur)="rename()" (keydown.enter)="$any($event.target).blur()" />
        <div dh-actions>
          @if (ws.can('edit_dashboards')) { <a st-button variant="secondary" routerLink="/trends" [queryParams]="filters.params()">{{ t('dashboards.addHere') }}</a> }
          <button st-button variant="secondary" type="button" [attr.aria-expanded]="notesOpen()" (click)="notesOpen.set(!notesOpen())">{{ t('dashboards.annotations') }} ({{ notes().length }})</button>
          @if (ws.can('edit_dashboards')) { <button st-button variant="secondary" type="button" data-testid="reports-open" [attr.aria-expanded]="reportsOpen()" (click)="reportsOpen.set(!reportsOpen())">{{ t('reports.action') }}</button> }
          @if (ws.can('edit_dashboards')) { <button st-button variant="danger" type="button" (click)="del.set(true)">{{ t('ana.delete') }}</button> }
        </div>
      </st-detail-head>

      @if (notesOpen()) {
        <section class="card notes" [attr.aria-label]="t('dashboards.annotations')">
          @if (ws.can('edit_dashboards')) { <form class="form-row" (submit)="$event.preventDefault(); addNote()">
            <label class="field"><span>{{ t('dashboards.noteDate') }}</span><input class="f" type="date" [value]="noteDate()" (input)="noteDate.set($any($event.target).value)" /></label>
            <label class="field grow"><span>{{ t('dashboards.noteText') }}</span><input class="f" [value]="noteText()" maxlength="500" (input)="noteText.set($any($event.target).value)" /></label>
            <button st-button variant="primary" type="submit" [disabled]="!noteText().trim() || !noteDate()">{{ t('ana.save') }}</button>
          </form> }
          @if (!notes().length) { <p class="muted small none">{{ t('dashboards.noNotes') }}</p> }
          <ul>@for (n of notes(); track n.id) { <li><span class="num muted">{{ noteDay(n) }}</span><span>{{ n.text }}</span>@if (ws.can('edit_dashboards')) { <st-icon-button icon="delete" [label]="t('ana.delete')" (pressed)="removeNote(n)" /> }</li> }</ul>
        </section>
      }

      @if (reportsOpen() && ws.canWrite() && ws.project(); as project) { <st-report-schedules [projectId]="project.id" [dashboardId]="id()" [widgetCount]="d.data() ? widgets().length : null" /> }

      <st-analysis-state [loading]="d.loading() || r.loading()" [error]="d.error() || r.error()" [hasData]="!!d.data()" [empty]="widgets().length === 0" [emptyTitle]="t('dashboards.empty')" [emptyText]="t('dashboards.emptyText')" (retry)="reloadAll()">
        <div class="grid">
          @for (w of widgets(); track w.id ?? $index; let i = $index) {
            <section class="card widget" [class.wide]="w.layout?.w === 2" [attr.aria-label]="w.title">
              <header>
                <h2 [attr.title]="w.title">{{ w.title }}</h2>
                @if (ws.can('edit_dashboards')) { <div class="actions">
                  <st-icon-button icon="up" [label]="t('ana.moveUp')" [disabled]="i === 0" (pressed)="move(i, -1)" />
                  <st-icon-button icon="down" [label]="t('ana.moveDown')" [disabled]="i === widgets().length - 1" (pressed)="move(i, 1)" />
                  <st-icon-button icon="wide" [label]="t('dashboards.wide')" [toggled]="w.layout?.w === 2" (pressed)="toggleWide(i)" />
                  <st-icon-button icon="edit" [label]="t('ana.edit')" (pressed)="retitle(i)" />
                  <st-icon-button icon="delete" [label]="t('ana.delete')" (pressed)="removing.set(w); removeOpen.set(true)" />
                </div> }
              </header>
              @if (result(w); as res) {
                @if (res.denied) { <p class="muted denied" role="status" data-test="widget-denied">{{ deniedWidget(res.denied) }}</p> }
                @else if (res.error) { <p class="err" role="alert">{{ res.error }}</p> }
                @else { <st-widget-view [type]="w.type" [params]="w.params" [result]="res.result" [title]="w.title" [annotations]="notes()" /> }
              } @else { <p class="muted small">…</p> }
              <a class="small" [routerLink]="route(w)" [queryParams]="query(w)" queryParamsHandling="merge">{{ t('ana.open') }} →</a>
            </section>
          }
        </div>
      </st-analysis-state>
      }
      <st-confirm-sheet [(open)]="del" [title]="t('dashboards.deleteTitle')" [message]="t('dashboards.deleteMsg', { name: name() })" [confirmLabel]="t('ana.delete')" [danger]="true" (confirmed)="removeDashboard()" />
      <st-confirm-sheet [(open)]="removeOpen" [title]="t('dashboards.removeTitle')" [message]="t('dashboards.removeMsg', { name: removing()?.title ?? '' })" [confirmLabel]="t('ana.delete')" [danger]="true" (confirmed)="remove(indexOf(removing()))" />
    </div>
  `,
  styles: [`
    /* Rename field drawn as the h1: same size and weight, text flush with the page column (the padding is pulled back by the margin). */
    .title { display: block; width: calc(100% + 2 * var(--sp-2)); min-width: 0; margin: 0 calc(var(--sp-2) * -1); padding: 2px calc(var(--sp-2) - 1px); color: var(--text);
      font-size: var(--fs-28); line-height: var(--lh-28); letter-spacing: var(--track-28); font-weight: 700; text-overflow: ellipsis;
      border: 1px solid transparent; border-radius: var(--r-control); background: transparent; transition: border-color var(--dur-instant) var(--ease), background-color var(--dur-instant) var(--ease); }
    .title:not([readonly]):hover, .title:not([readonly]):focus-visible { border-color: var(--border-strong); background: var(--control-bg); }
    .title:focus-visible { outline-offset: 1px; } .title[readonly] { cursor: default; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-4); } .widget { display: grid; gap: var(--sp-3); align-content: start; } .widget.wide { grid-column: 1 / -1; }
    @media (max-width: 800px) { .grid { grid-template-columns: minmax(0, 1fr); } }
    /* The title keeps at least 12 characters and may take two lines; the five buttons wrap under it on a narrow card instead of cutting it to "Enton…". */
    .widget header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: var(--sp-1) var(--sp-2); }
    .widget h2 { flex: 1 1 12ch; min-width: 0; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow-wrap: anywhere; }
    .widget header .actions { flex: none; gap: 0; margin-left: auto; }
    /* one column below 800px: "wide" changes nothing there */
    @media (max-width: 800px) { .widget header st-icon-button[icon='wide'] { display: none; } }
    /* "Open →": a real touch target, as wide as its text only */
    .widget > a.small { justify-self: start; display: inline-flex; align-items: center; min-height: var(--hit); }
    .err { color: var(--danger-text); margin: 0; } .none { margin: 0; } .denied { margin: 0; } .notes ul { list-style: none; margin: var(--sp-3) 0 0; padding: 0; display: grid; gap: var(--sp-1); } .notes li { display: flex; gap: var(--sp-3); align-items: center; } .notes li span:nth-child(2) { flex: 1; } .grow { flex: 1 1 200px; }`],
})
export class DashboardPage {
  readonly id = input.required<string>();
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);

  protected readonly d = analysis(() => { const p = this.ws.project()?.id; return p ? { p, id: this.id() } : null; }, (q) => this.api.dashboard(q.p, q.id), 0);
  /**
   * Every widget runs under the period, environment, version and cohorts of the toolbar (what the chips show), two at a time; a failing widget reports
   * its error without breaking the others. Reloaded after any change to the widget list or to the chips; the clock is read at each run.
   */
  protected readonly r = analysis(() => {
    const p = this.ws.project()?.id, d = this.d.data(), f = this.filters.value();
    // Only what a run depends on (not the layout): the request is serialised to tell two runs apart.
    return p && d ? { p, widgets: d.widgets.map((w) => ({ id: w.id, type: w.type, params: w.params })), k: d.updatedAt, range: f.range, from: f.from, to: f.to, env: f.env, version: f.version, cohort: f.cohort, notCohort: f.notCohort } : null;
  }, (q) => this.runWidgets(q.p, q.widgets), 0);
  protected readonly widgets = computed<Widget[]>(() => this.d.data()?.widgets ?? []);
  protected readonly byId = computed(() => new Map((this.r.data() ?? []).map((x) => [x.id, x])));
  protected readonly name = signal('');
  /** The title field holds something the user typed that is not saved yet (until its rename is answered). */
  private nameEdited = false;
  private nameOf = '';
  protected readonly del = signal(false);
  /** The widget whose removal is being confirmed. */
  protected readonly removing = signal<Widget | null>(null);
  protected readonly removeOpen = signal(false);
  protected readonly notesOpen = signal(false);
  protected readonly reportsOpen = signal(false);
  protected readonly notes = signal<Annotation[]>([]);
  protected readonly noteDate = signal(localDay(new Date())); // the user's day, not the UTC one (after 22:00 in Paris UTC is already tomorrow)
  protected readonly noteText = signal('');
  private noteBusy = false;

  constructor() {
    leaveOnProjectChange(this.ws, () => void this.router.navigate(['/dashboards'], { queryParams: this.filters.params() }));
    // The title follows the server's answers, except while the user is typing one: a save answer must not wipe it.
    effect(() => {
      const d = this.d.data(), id = this.id();
      if (id !== this.nameOf) { this.nameOf = id; this.nameEdited = false; } // another dashboard: what was typed belonged to the previous one
      if (d && !this.nameEdited) this.name.set(d.name);
    });
    effect(() => { const p = this.ws.project()?.id; if (p) untracked(() => { this.notes.set([]); void this.loadNotes(p); }); });
  }

  private runWidgets(p: string, widgets: Pick<Widget, 'id' | 'type' | 'params'>[]): Observable<WidgetResult[]> {
    const bar = toQueryFilters(this.filters.value(), this.ws.project()?.timezone);
    // A widget split or filtered by property values is not run for a custom role without view_personal_data (the server would refuse
    // it): its card says why instead. Stripping the breakdown would draw a different chart under the same title.
    const pd = this.ws.can('view_personal_data');
    return from(widgets.map((w, i) => ({ w, i }))).pipe(
      mergeMap(({ w, i }) => {
        const denied = pd ? null : personalDataUse(w.params);
        if (denied) return of({ i, r: { id: w.id ?? '', type: w.type, denied } as WidgetResult });
        return this.api.run<unknown>(p, w.type, withToolbar(w.params ?? {}, bar)).pipe(
          map((result) => ({ i, r: { id: w.id ?? '', type: w.type, result } as WidgetResult })),
          catchError((e) => of({ i, r: { id: w.id ?? '', type: w.type, ...refusalOf(this.t, e) } as WidgetResult })),
        );
      }, 2),
      toArray(),
      map((rows) => rows.sort((a, b) => a.i - b.i).map((x) => x.r)),
    );
  }

  protected result = (w: Widget): WidgetResult | undefined => this.byId().get(w.id ?? '');
  protected deniedWidget(reason: NonNullable<WidgetResult['denied']>): string {
    return roleNotice(this.ws, this.t, 'dashboards.widgetDenied.' + reason);
  }
  protected route = (w: Widget) => widgetRoute(w).path;
  protected query = (w: Widget) => ({ ...widgetQuery(w) });
  protected reloadAll() { this.d.reload(); }

  private notesGen = 0;
  private async loadNotes(p: string) {
    const gen = ++this.notesGen;
    const n = await firstValueFrom(this.api.annotations(p)).catch(() => [] as Annotation[]);
    if (gen === this.notesGen && this.ws.project()?.id === p) this.notes.set(n); // the project changed meanwhile: its notes are not these
  }

  /**
   * Saves (and the rename) run one after the other: each edit is computed from the list the previous save returned, so a second click during a
   * save is neither lost nor resurrects what the first one removed, and an answer can never bring back an older name or list.
   * Edits aim at a widget (its id), not at the index shown when clicking.
   */
  private queue: Promise<void> = Promise.resolve();
  /** The chain never rejects: a job that throws must not make every later `.then` skip its job. */
  private enqueue(job: () => Promise<void>): void { this.queue = this.queue.then(job).catch(() => undefined); }
  private save(edit: (current: Widget[]) => Widget[] | null): void {
    const p = this.ws.project()?.id, id = this.id();
    if (!p) return;
    this.enqueue(() => this.runSave(p, id, edit));
  }
  /** Another project or dashboard is on screen since the click: the edit is dropped, and the user is told. */
  private abandoned(p: string, id: string): boolean {
    if (this.ws.project()?.id === p && this.id() === id) return false;
    this.toasts.show(this.t('dashboards.editAbandoned'), 'error');
    return true;
  }
  private async runSave(p: string, id: string, edit: (current: Widget[]) => Widget[] | null): Promise<void> {
    const here = () => this.ws.project()?.id === p && this.id() === id;
    if (this.abandoned(p, id)) return;
    try {
      const widgets = edit(this.widgets());
      if (!widgets) return; // the target widget is already gone, or nothing would change
      const x = await firstValueFrom(this.api.updateDashboard(p, id, { widgets, updatedAt: this.d.data()?.updatedAt }));
      if (here()) this.d.data.set(x);
    } catch (e) {
      this.toasts.show(failureText(this.t, e), 'error');
      // The next queued edit must start from what the server holds, not from the list that just failed to save.
      try { const x = await firstValueFrom(this.api.dashboard(p, id)); if (here()) this.d.data.set(x); } catch { this.d.reload(); }
    }
  }
  /** Edits widget `i` of the list on screen. A widget without an id cannot be told apart from another after a removal: never aimed at by position. */
  private editWidget(i: number, fn: (current: Widget[], j: number) => Widget[] | null): void {
    const w = this.widgets()[i];
    if (!w) return;
    if (!w.id) { console.warn('[dashboard] edit refused: the widget has no id', w.title); return; }
    this.save((cur) => { const j = cur.findIndex((x) => x.id === w.id); return j < 0 ? null : fn(cur, j); });
  }
  protected typeName(v: string) { this.nameEdited = true; this.name.set(v); }
  protected rename() {
    const n = this.name().trim(), p = this.ws.project()?.id, id = this.id();
    if (!n || n === this.d.data()?.name || !p) { this.nameEdited = false; this.name.set(this.d.data()?.name ?? n); return; }
    // In the queue with the widget saves, so that none of their answers (which carry the name they started from) can put the old name back.
    this.enqueue(async () => {
      // The field is handed back to the server's name only if the user has not typed something else meanwhile.
      const settle = (failed: boolean) => { if (this.name().trim() !== n) return; if (failed) this.name.set(this.d.data()?.name ?? n); this.nameEdited = false; };
      if (this.abandoned(p, id)) return settle(true);
      try {
        const x = await firstValueFrom(this.api.updateDashboard(p, id, { name: n }));
        if (this.ws.project()?.id === p && this.id() === id) this.d.data.set(x);
        settle(false);
      } catch (e) { this.toasts.show(failureText(this.t, e), 'error'); settle(true); }
    });
  }
  protected move(i: number, by: number) { this.editWidget(i, (cur, j) => moveItem(cur, j, by)); }
  protected toggleWide(i: number) { this.editWidget(i, (cur, j) => cur.map((w, k) => (k === j ? { ...w, layout: { ...w.layout, w: w.layout?.w === 2 ? 1 : 2 } } : w))); }
  protected indexOf(w: Widget | null): number { return this.widgets().findIndex((x) => x === w || (!!w?.id && x.id === w.id)); }
  protected remove(i: number) { this.editWidget(i, (cur, j) => removeAt(cur, j)); }
  protected retitle(i: number) {
    const t = prompt(this.t('dashboards.widgetTitle'), this.widgets()[i]?.title)?.trim(); // native prompt: one-line rename, no extra sheet to maintain
    if (t && t !== this.widgets()[i]?.title) this.editWidget(i, (cur, j) => patchAt(cur, j, { title: t }));
  }
  protected async removeDashboard() {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { await firstValueFrom(this.api.deleteDashboard(p, this.id())); void this.router.navigate(['/dashboards'], { queryParams: this.filters.params() }); } catch (e) { this.toasts.show(failureText(this.t, e), 'error'); }
  }
  /** The day a note is drawn on: its instant read in the project's zone, like the chart buckets. */
  protected noteDay(n: Annotation): string { return dayLabel(dayInZone(n.ts, this.ws.project()?.timezone ?? 'UTC'), this.i18n.lang()); }
  protected async addNote() {
    const p = this.ws.project()?.id, text = this.noteText().trim(), date = this.noteDate();
    const ts = date ? dayStartIso(date, this.ws.project()?.timezone ?? 'UTC') : null; // start of that day in the project's zone, not midnight UTC (which is the evening before west of Greenwich)
    if (!p || !text || !ts || this.noteBusy) return; // empty text or date, or a second click while the first is being saved
    this.noteBusy = true;
    try { await firstValueFrom(this.api.addAnnotation(p, { ts, text })); if (this.ws.project()?.id === p) this.noteText.set(''); await this.loadNotes(p); } catch (e) { this.toasts.show(failureText(this.t, e), 'error'); } finally { this.noteBusy = false; }
  }
  protected async removeNote(n: Annotation) {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { await firstValueFrom(this.api.deleteAnnotation(p, n.id)); await this.loadNotes(p); } catch (e) { this.toasts.show(failureText(this.t, e), 'error'); }
  }
}
