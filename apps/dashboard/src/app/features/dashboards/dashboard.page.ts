import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Annotation, Widget, WidgetResult } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, ConfirmSheet, IconButton, Toasts } from '../../ui';
import { analysis, errorMessage } from '../analytics-shared/analysis';
import { AnalysisState } from '../analytics-shared/parts';
import { WIDGET_ROUTE, moveItem, widgetQuery } from './widget.logic';
import { WidgetView } from './widget-view';
import { patchAt, removeAt } from '../../core/list';

/** One dashboard: grid of saved widgets (rename, resize, reorder, remove, reopen in its view) and chart annotations. */
@Component({
  selector: 'st-dashboard-page',
  imports: [AnalysisState, Button, ConfirmSheet, IconButton, WidgetView, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page" style="--accent: var(--series-3)">
      <div class="page-head">
        <div class="titles"><a routerLink="/dashboards" [queryParams]="filters.params()" class="small">← {{ t('nav.dashboards') }}</a>
          <input class="f title" [value]="name()" [attr.aria-label]="t('ana.name')" [readOnly]="!ws.canWrite()" (input)="name.set($any($event.target).value)" (blur)="rename()" (keydown.enter)="$any($event.target).blur()" /></div>
        <div class="actions">
          @if (ws.canWrite()) { <a st-button variant="secondary" routerLink="/trends" [queryParams]="filters.params()">{{ t('dashboards.addWidget') }}</a> }
          <button st-button variant="secondary" type="button" [attr.aria-expanded]="notesOpen()" (click)="notesOpen.set(!notesOpen())">{{ t('dashboards.annotations') }} ({{ notes().length }})</button>
          @if (ws.canWrite()) { <button st-button variant="danger" type="button" (click)="del.set(true)">{{ t('ana.delete') }}</button> }
        </div>
      </div>

      @if (notesOpen()) {
        <section class="card notes" [attr.aria-label]="t('dashboards.annotations')">
          <form class="form-row" (submit)="$event.preventDefault(); addNote()">
            <label class="field"><span>{{ t('dashboards.noteDate') }}</span><input class="f" type="date" [value]="noteDate()" (input)="noteDate.set($any($event.target).value)" /></label>
            <label class="field grow"><span>{{ t('dashboards.noteText') }}</span><input class="f" [value]="noteText()" maxlength="500" (input)="noteText.set($any($event.target).value)" /></label>
            <button st-button variant="primary" type="submit" [disabled]="!noteText().trim() || !noteDate()">{{ t('ana.save') }}</button>
          </form>
          <ul>@for (n of notes(); track n.id) { <li><span class="num muted">{{ n.ts.slice(0, 10) }}</span><span>{{ n.text }}</span><st-icon-button icon="delete" [label]="t('ana.delete')" (pressed)="removeNote(n)" /></li> }</ul>
        </section>
      }

      <st-analysis-state [loading]="d.loading() || r.loading()" [error]="d.error() || r.error()" [hasData]="!!d.data()" [empty]="widgets().length === 0" [emptyTitle]="t('dashboards.empty')" [emptyText]="t('dashboards.emptyText')" (retry)="reloadAll()">
        <div class="grid">
          @for (w of widgets(); track w.id ?? $index; let i = $index) {
            <section class="card widget" [class.wide]="w.layout?.w === 2" [attr.aria-label]="w.title">
              <header>
                <h2 [attr.title]="w.title">{{ w.title }}</h2>
                @if (ws.canWrite()) { <div class="actions">
                  <st-icon-button icon="up" [label]="t('ana.moveUp')" [disabled]="i === 0" (pressed)="move(i, -1)" />
                  <st-icon-button icon="down" [label]="t('ana.moveDown')" [disabled]="i === widgets().length - 1" (pressed)="move(i, 1)" />
                  <st-icon-button icon="wide" [label]="t('dashboards.wide')" [toggled]="w.layout?.w === 2" (pressed)="toggleWide(i)" />
                  <st-icon-button icon="edit" [label]="t('ana.edit')" (pressed)="retitle(i)" />
                  <st-icon-button icon="delete" [label]="t('ana.delete')" (pressed)="remove(i)" />
                </div> }
              </header>
              @if (result(w); as res) {
                @if (res.error) { <p class="err" role="alert">{{ res.error }}</p> }
                @else { <st-widget-view [type]="w.type" [result]="res.result" [title]="w.title" [annotations]="notes()" /> }
              } @else { <p class="muted small">…</p> }
              <a class="small" [routerLink]="route(w)" [queryParams]="query(w)" queryParamsHandling="merge">{{ t('ana.open') }} →</a>
            </section>
          }
        </div>
      </st-analysis-state>
      <st-confirm-sheet [(open)]="del" [title]="t('dashboards.deleteTitle')" [message]="t('dashboards.deleteMsg', { name: name() })" [confirmLabel]="t('ana.delete')" [danger]="true" (confirmed)="removeDashboard()" />
    </div>
  `,
  styles: [`.titles { display: grid; gap: var(--sp-1); } .title { font-size: var(--fs-22); font-weight: 650; border-color: transparent; background: transparent; min-width: 240px; } .title:hover, .title:focus { border-color: var(--border-strong); background: var(--surface); }
    .page-head .actions { align-items: center; } .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-4); } .widget { display: grid; gap: var(--sp-3); align-content: start; } .widget.wide { grid-column: 1 / -1; }
    @media (max-width: 800px) { .grid { grid-template-columns: minmax(0, 1fr); } }
    .widget header { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); } .widget h2 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .widget header .actions { flex: none; gap: 0; }
    .err { color: var(--danger-text); margin: 0; } .notes ul { list-style: none; margin: var(--sp-3) 0 0; padding: 0; display: grid; gap: var(--sp-1); } .notes li { display: flex; gap: var(--sp-3); align-items: center; } .notes li span:nth-child(2) { flex: 1; } .grow { flex: 1 1 200px; }`],
})
export class DashboardPage {
  readonly id = input.required<string>();
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);

  protected readonly d = analysis(() => { const p = this.ws.project()?.id; return p ? { p, id: this.id() } : null; }, (q) => this.api.dashboard(q.p, q.id), 0);
  /** Results are computed server side for all widgets in one call; reloaded after any change to the widget list. */
  protected readonly r = analysis(() => { const p = this.ws.project()?.id, d = this.d.data(); return p && d ? { p, id: this.id(), k: d.updatedAt } : null; }, (q) => this.api.dashboardResults(q.p, q.id), 0);
  protected readonly widgets = computed<Widget[]>(() => this.d.data()?.widgets ?? []);
  protected readonly byId = computed(() => new Map((this.r.data() ?? []).map((x) => [x.id, x])));
  protected readonly name = signal('');
  protected readonly del = signal(false);
  protected readonly notesOpen = signal(false);
  protected readonly notes = signal<Annotation[]>([]);
  protected readonly noteDate = signal(new Date().toISOString().slice(0, 10));
  protected readonly noteText = signal('');

  constructor() {
    effect(() => { const d = this.d.data(); if (d) this.name.set(d.name); });
    effect(() => { const p = this.ws.project()?.id; if (p) void this.loadNotes(p); });
  }

  protected result = (w: Widget): WidgetResult | undefined => this.byId().get(w.id ?? '');
  protected route = (w: Widget) => WIDGET_ROUTE[w.type].path;
  protected query = (w: Widget) => ({ ...widgetQuery(w) });
  protected reloadAll() { this.d.reload(); }

  private async loadNotes(p: string) { this.notes.set(await firstValueFrom(this.api.annotations(p)).catch(() => [])); }

  /**
   * Saves run one after the other: each edit is computed from the list the previous save returned, so a second click during a save is
   * neither lost nor resurrects what the first one removed. Edits aim at a widget (its id), not at the index shown when clicking.
   */
  private queue: Promise<void> = Promise.resolve();
  private save(edit: (current: Widget[]) => Widget[] | null): void {
    const p = this.ws.project()?.id, id = this.id();
    if (!p) return;
    this.queue = this.queue.then(() => this.runSave(p, id, edit));
  }
  /** Never rejects (the queue must keep going). */
  private async runSave(p: string, id: string, edit: (current: Widget[]) => Widget[] | null): Promise<void> {
    const here = () => this.ws.project()?.id === p && this.id() === id;
    if (!here()) return; // another project or dashboard on screen since the click
    const widgets = edit(this.widgets());
    if (!widgets) return; // the target widget is already gone
    try { const x = await firstValueFrom(this.api.updateDashboard(p, id, { widgets })); if (here()) this.d.data.set(x); }
    catch (e) {
      this.toasts.show(errorMessage(e), 'error');
      // The next queued edit must start from what the server holds, not from the list that just failed to save.
      try { const x = await firstValueFrom(this.api.dashboard(p, id)); if (here()) this.d.data.set(x); } catch { this.d.reload(); }
    }
  }
  /** Where `w` is in `current` (by id; by its shown position when it has none), -1 when gone. */
  private locate(current: Widget[], w: Widget, shown: number): number {
    return w.id ? current.findIndex((x) => x.id === w.id) : current[shown] ? shown : -1;
  }
  private editWidget(i: number, fn: (current: Widget[], j: number) => Widget[]): void {
    const w = this.widgets()[i];
    if (!w) return;
    this.save((cur) => { const j = this.locate(cur, w, i); return j < 0 ? null : fn(cur, j); });
  }
  protected rename() {
    const n = this.name().trim(), p = this.ws.project()?.id, id = this.id();
    if (!n || n === this.d.data()?.name || !p) { this.name.set(this.d.data()?.name ?? n); return; }
    // Only the name is taken from the answer: its widgets may predate a widget save that finished meanwhile.
    void firstValueFrom(this.api.updateDashboard(p, id, { name: n }))
      .then((x) => { if (this.ws.project()?.id === p && this.id() === id) this.d.data.update((cur) => (cur ? { ...cur, name: x.name } : cur)); })
      .catch((e) => this.toasts.show(errorMessage(e), 'error'));
  }
  protected move(i: number, by: number) { this.editWidget(i, (cur, j) => moveItem(cur, j, by)); }
  protected toggleWide(i: number) { this.editWidget(i, (cur, j) => cur.map((w, k) => (k === j ? { ...w, layout: { ...w.layout, w: w.layout?.w === 2 ? 1 : 2 } } : w))); }
  protected remove(i: number) { this.editWidget(i, (cur, j) => removeAt(cur, j)); }
  protected retitle(i: number) {
    const t = prompt(this.t('dashboards.widgetTitle'), this.widgets()[i]?.title)?.trim(); // native prompt: one-line rename, no extra sheet to maintain
    if (t) this.editWidget(i, (cur, j) => patchAt(cur, j, { title: t }));
  }
  protected async removeDashboard() {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { await firstValueFrom(this.api.deleteDashboard(p, this.id())); void this.router.navigate(['/dashboards'], { queryParams: this.filters.params() }); } catch (e) { this.toasts.show(errorMessage(e), 'error'); }
  }
  protected async addNote() {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { await firstValueFrom(this.api.addAnnotation(p, { ts: `${this.noteDate()}T00:00:00Z`, text: this.noteText().trim() })); this.noteText.set(''); await this.loadNotes(p); } catch (e) { this.toasts.show(errorMessage(e), 'error'); }
  }
  protected async removeNote(n: Annotation) {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { await firstValueFrom(this.api.deleteAnnotation(p, n.id)); await this.loadNotes(p); } catch (e) { this.toasts.show(errorMessage(e), 'error'); }
  }
}
