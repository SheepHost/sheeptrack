import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Annotation, Widget, WidgetResult } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, ConfirmSheet, Toasts } from '../../ui';
import { analysis, errorMessage } from '../analytics-shared/analysis';
import { AnalysisState, FORM_CSS } from '../analytics-shared/parts';
import { WIDGET_ROUTE, moveItem, widgetQuery } from './widget.logic';
import { WidgetView } from './widget-view';

/** One dashboard: grid of saved widgets (rename, resize, reorder, remove, reopen in its view) and chart annotations. */
@Component({
  selector: 'st-dashboard-page',
  imports: [AnalysisState, Button, ConfirmSheet, WidgetView, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page" style="--accent: var(--series-3)">
      <div class="page-head">
        <div class="titles"><a routerLink="/dashboards" [queryParams]="filters.params()" class="small">← {{ t('nav.dashboards') }}</a>
          <input class="f title" [value]="name()" [attr.aria-label]="t('ana.name')" (input)="name.set($any($event.target).value)" (blur)="rename()" (keydown.enter)="$any($event.target).blur()" /></div>
        <div class="actions">
          <a st-button variant="secondary" routerLink="/dashboards/insights" [queryParams]="filters.params()">{{ t('dashboards.addWidget') }}</a>
          <button st-button variant="secondary" type="button" [attr.aria-expanded]="notesOpen()" (click)="notesOpen.set(!notesOpen())">{{ t('dashboards.annotations') }} ({{ notes().length }})</button>
          <button st-button variant="danger" type="button" (click)="del.set(true)">{{ t('ana.delete') }}</button>
        </div>
      </div>

      @if (notesOpen()) {
        <section class="card notes" [attr.aria-label]="t('dashboards.annotations')">
          <form class="row" (submit)="$event.preventDefault(); addNote()">
            <label class="field"><span>{{ t('dashboards.noteDate') }}</span><input class="f" type="date" [value]="noteDate()" (input)="noteDate.set($any($event.target).value)" /></label>
            <label class="field grow"><span>{{ t('dashboards.noteText') }}</span><input class="f" [value]="noteText()" maxlength="500" (input)="noteText.set($any($event.target).value)" /></label>
            <button st-button variant="primary" type="submit" [disabled]="!noteText().trim() || !noteDate()">{{ t('ana.save') }}</button>
          </form>
          <ul>@for (n of notes(); track n.id) { <li><span class="num muted">{{ n.ts.slice(0, 10) }}</span><span>{{ n.text }}</span><button st-button variant="ghost" size="sm" type="button" (click)="removeNote(n)" [attr.aria-label]="t('ana.delete')">×</button></li> }</ul>
        </section>
      }

      <st-analysis-state [loading]="d.loading() || r.loading()" [error]="d.error() || r.error()" [hasData]="!!d.data()" [empty]="widgets().length === 0" [emptyTitle]="t('dashboards.empty')" [emptyText]="t('dashboards.emptyText')" (retry)="reloadAll()">
        <div class="grid">
          @for (w of widgets(); track w.id ?? $index; let i = $index) {
            <section class="card widget" [class.wide]="w.layout?.w === 2" [attr.aria-label]="w.title">
              <header>
                <h2 [attr.title]="w.title">{{ w.title }}</h2>
                <div class="actions">
                  <button st-button variant="ghost" size="sm" type="button" [disabled]="i === 0" (click)="move(i, -1)" [attr.aria-label]="t('ana.moveUp')">↑</button>
                  <button st-button variant="ghost" size="sm" type="button" [disabled]="i === widgets().length - 1" (click)="move(i, 1)" [attr.aria-label]="t('ana.moveDown')">↓</button>
                  <button st-button variant="ghost" size="sm" type="button" (click)="toggleWide(i)" [attr.aria-pressed]="w.layout?.w === 2" [attr.aria-label]="t('dashboards.wide')">⇔</button>
                  <button st-button variant="ghost" size="sm" type="button" (click)="retitle(i)" [attr.aria-label]="t('ana.edit')">✎</button>
                  <button st-button variant="ghost" size="sm" type="button" (click)="remove(i)" [attr.aria-label]="t('ana.delete')">×</button>
                </div>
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
  styles: [`:host { display: block; min-width: 0; } .page > * { min-width: 0; } .titles { display: grid; gap: var(--sp-1); } .title { font-size: var(--fs-22); font-weight: 650; border-color: transparent; background: transparent; min-width: 240px; } .title:hover, .title:focus { border-color: var(--border-strong); background: var(--surface); }
    .page-head .actions { align-items: center; } .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-4); } .widget { display: grid; gap: var(--sp-3); align-content: start; } .widget.wide { grid-column: 1 / -1; }
    @media (max-width: 800px) { .grid { grid-template-columns: minmax(0, 1fr); } }
    .widget header { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-2); } .widget h2 { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .widget header .actions { flex: none; gap: 0; }
    .err { color: var(--danger-text); margin: 0; } .notes ul { list-style: none; margin: var(--sp-3) 0 0; padding: 0; display: grid; gap: var(--sp-1); } .notes li { display: flex; gap: var(--sp-3); align-items: center; } .notes li span:nth-child(2) { flex: 1; } .grow { flex: 1 1 200px; } ${FORM_CSS}`],
})
export class DashboardPage {
  readonly id = input.required<string>();
  protected readonly t = inject(I18n).t;
  protected readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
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

  private async save(widgets: Widget[]): Promise<void> {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { this.d.data.set(await firstValueFrom(this.api.updateDashboard(p, this.id(), { widgets }))); }
    catch (e) { this.toasts.show(errorMessage(e), 'error'); this.d.reload(); }
  }
  protected rename() {
    const n = this.name().trim(), p = this.ws.project()?.id;
    if (!n || n === this.d.data()?.name || !p) { this.name.set(this.d.data()?.name ?? n); return; }
    void firstValueFrom(this.api.updateDashboard(p, this.id(), { name: n })).then((x) => this.d.data.set(x)).catch((e) => this.toasts.show(errorMessage(e), 'error'));
  }
  protected move(i: number, by: number) { void this.save(moveItem(this.widgets(), i, by)); }
  protected toggleWide(i: number) { void this.save(this.widgets().map((w, j) => (j === i ? { ...w, layout: { ...w.layout, w: w.layout?.w === 2 ? 1 : 2 } } : w))); }
  protected remove(i: number) { void this.save(this.widgets().filter((_, j) => j !== i)); }
  protected retitle(i: number) {
    const t = prompt(this.t('dashboards.widgetTitle'), this.widgets()[i].title)?.trim(); // native prompt: one-line rename, no extra sheet to maintain
    if (t) void this.save(this.widgets().map((w, j) => (j === i ? { ...w, title: t } : w)));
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
