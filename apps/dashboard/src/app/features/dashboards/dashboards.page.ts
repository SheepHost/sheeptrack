import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Dashboard } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, Sheet } from '../../ui';
import { analysis, failureText } from '../analytics-shared/analysis';
import { AnalysisState } from '../analytics-shared/parts';
import { HelpLink } from '../help/help-link';
import { ProjectGate } from '../observe/project-gate';

/** Saved dashboards (FR-ADV): list, create, open. Widgets are added from Insights / Funnels / Retention. */
@Component({
  selector: 'st-dashboards-page',
  imports: [ProjectGate, HelpLink, AnalysisState, Button, Sheet, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('nav.dashboards') }}</h1><st-help-link view="dashboards" />
        <div class="actions">
          <a st-button variant="secondary" routerLink="/trends" [queryParams]="filters.params()">{{ t('dashboards.newInsight') }}</a>
          @if (ws.can('edit_dashboards') && a.data()?.length !== 0) { <button st-button variant="primary" type="button" (click)="openNew()">{{ t('dashboards.newDashboard') }}</button> }
        </div>
      </div>
      <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!a.data()" [empty]="a.data()?.length === 0" [emptyTitle]="t('dashboards.none')" [emptyHelp]="'tableaux-de-bord'" [emptyText]="t('dashboards.noneText')" (retry)="a.reload()">
        @if (ws.can('edit_dashboards')) { <button empty-action st-button variant="primary" type="button" (click)="openNew()">{{ t('dashboards.newDashboard') }}</button> }
        <ul class="cards">
          @for (d of a.data(); track d.id) {
            <li>
              <a class="card" [routerLink]="['/dashboards', d.id]" [queryParams]="filters.params()">
                <strong>{{ d.name }}</strong>
                <span class="muted small">{{ d.widgets.length === 1 ? t('dashboards.widgetCount.one') : t('dashboards.widgetCount', { n: d.widgets.length }) }} · {{ i18n.date(d.updatedAt) }}</span>
              </a>
            </li>
          }
        </ul>
      </st-analysis-state>
      <st-sheet [(open)]="sheet" [title]="t('dashboards.newDashboard')">
        <label class="field"><span>{{ t('ana.name') }}</span><input class="f" maxlength="100" [value]="name()" (input)="name.set($any($event.target).value)" (keydown.enter)="create()" /></label>
        @if (err()) { <p class="err" role="alert">{{ err() }}</p> }
        <ng-container sheet-actions>
          <button st-button variant="ghost" type="button" (click)="sheet.set(false)">{{ t('ana.cancel') }}</button>
          <button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!name().trim()" (click)="create()">{{ t('ana.save') }}</button>
        </ng-container>
      </st-sheet>
    </div></st-project-gate>
  `,
  styles: [`.cards { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: var(--sp-4); }
    a.card { display: grid; gap: var(--sp-2); text-decoration: none; color: inherit; min-height: 88px; align-content: start; transition: transform var(--dur-instant) var(--ease); } a.card:hover { background: var(--surface-2); } a.card:active { transform: scale(.985); }
    a.card:focus-visible { outline: 2px solid var(--focus); } .err { color: var(--danger-text); margin: 0; } .page-head .actions { align-items: center; }`],
})
export class DashboardsPage {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  private readonly router = inject(Router);
  protected readonly a = analysis<string, Dashboard[]>(() => this.ws.project()?.id ?? null, (p) => this.api.dashboards(p), 0);
  protected readonly sheet = signal(false);
  protected readonly name = signal('');
  protected readonly busy = signal(false);
  protected readonly err = signal('');
  protected readonly canCreate = computed(() => !!this.name().trim());

  protected openNew() { this.name.set(''); this.err.set(''); this.sheet.set(true); }
  protected async create(): Promise<void> {
    const p = this.ws.project()?.id;
    if (!p || !this.canCreate() || this.busy()) return; // Enter repeated would create two dashboards
    this.busy.set(true); this.err.set('');
    try {
      const d = await firstValueFrom(this.api.createDashboard(p, { name: this.name().trim() }));
      this.sheet.set(false);
      void this.router.navigate(['/dashboards', d.id], { queryParams: this.filters.params() });
    } catch (e) { this.err.set(failureText(this.t, e)); } finally { this.busy.set(false); }
  }
}
