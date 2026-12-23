import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Cohort } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { warnOnUnsaved } from '../../core/unsaved';
import { Workspace } from '../../core/workspace';
import { deniedText } from '../observe/denied';
import { BackLink, Badge, Button, ConfirmSheet, DetailHead, Table, Toasts } from '../../ui';
import { analysis, failureText } from '../analytics-shared/analysis';
import { Gone } from '../analytics-shared/gone';
import { AnalysisState } from '../analytics-shared/parts';
import { cohortNamesPeople } from '../../shell/cohort-filter';
import { CohortRules } from './cohort-rules';
import { roleNotice } from '../analytics-shared/personal-data';
import { leaveOnProjectChange } from '../analytics-shared/leave';
import { RulesDraft, emptyRules, fromDefinition, parseCsvIds, ruleWithoutValue, toDefinition } from './cohorts.logic';

/** One cohort: rules (dynamic) or CSV replacement (static), recompute, paginated members, CSV export, delete. */
@Component({
  selector: 'st-cohort-detail-page',
  imports: [AnalysisState, BackLink, Table, Button, Badge, ConfirmSheet, CohortRules, DetailHead, Gone, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <st-back-link link="/cohorts" [query]="filters.params()" [label]="t('nav.cohorts')" />
      @if (c.missing()) { <st-gone link="/cohorts" [query]="filters.params()" /> } @else {
      <st-detail-head>
        <h1>{{ cohort()?.name ?? '...' }}</h1>
        <div dh-actions>
          @if (usable()) {
            <a st-button variant="secondary" routerLink="/retention" [queryParams]="filtered()">{{ t('cohorts.seeRetention') }}</a>
            @if (ws.can('view_replays')) { <a st-button variant="secondary" routerLink="/sessions" [queryParams]="filtered()">{{ t('cohorts.seeReplays') }}</a> }
          }
          @if (ws.can('manage_cohorts') && cohort()?.kind === 'dynamic') { <button st-button variant="secondary" type="button" [loading]="busy()" (click)="recompute()">{{ t('cohorts.recompute') }}</button> }
          @if (ws.can('export_data') && ws.can('view_personal_data')) { <a st-button variant="secondary" [href]="csvUrl()" download="cohort.csv">{{ t('cohorts.exportCsv') }}</a> }
          @if (ws.can('manage_cohorts')) { <button st-button variant="danger" type="button" (click)="del.set(true)">{{ t('ana.delete') }}</button> }
        </div>
        @if (cohort(); as co) {
          <p dh-meta>
            <st-badge>{{ t('cohorts.kind.' + co.kind) }}</st-badge>
            <span class="num">{{ t('cohorts.membersCount', { n: i18n.number(members.data()?.total ?? co.memberCount ?? 0) }) }}</span>
            @if (co.lastComputedAt) { <span>{{ t('cohorts.computedAt', { d: i18n.date(co.lastComputedAt) }) }}</span> }
          </p>
        }
      </st-detail-head>
      <st-analysis-state [loading]="c.loading()" [error]="c.error()" [hasData]="!!cohort()" (retry)="c.reload()">
        @if (cohort(); as co) {
          <section class="card form">
            @if (!canEdit()) { <p class="muted small" role="status">{{ readOnly() }}</p> }
            <fieldset class="form" [disabled]="!canEdit()">
            <div class="form-row">
              <label class="field grow"><span>{{ t('ana.name') }}</span><input class="f" maxlength="100" [value]="name()" (input)="name.set($any($event.target).value)" /></label>
            </div>
            @if (co.kind === 'dynamic') { <st-cohort-rules [(value)]="rules" /> }
            @else if (!ws.can('view_personal_data')) { <p class="muted small" role="status" data-test="static-denied">{{ staticDenied() }}</p> }
            @else {
              <label class="field"><span>{{ t('cohorts.replaceCsv') }}</span><input class="f" type="file" accept=".csv,text/csv,text/plain" (change)="file($event)" /></label>
              @if (csvIds().length) { <p class="small muted">{{ t('cohorts.csvCount', { n: csvIds().length }) }}</p> }
            }
            </fieldset>
            @if (err()) { <p class="err" role="alert">{{ err() }}</p> }
            @if (ws.can('manage_cohorts')) { <div class="actions"><button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!dirty()" (click)="save()">{{ t('ana.save') }}</button></div> }
          </section>
          <section class="card">
            <h2>{{ t('cohorts.members') }}</h2>
            @if (!ws.can('view_personal_data')) { <p class="muted" role="status" data-test="capability-notice">{{ membersDenied() }}</p> } @else {
            <st-analysis-state [loading]="members.loading()" [error]="members.error()" [hasData]="!!members.data()" [empty]="members.data()?.total === 0" [emptyTitle]="t('cohorts.noMembers')" (retry)="members.reload()">
              <st-table [columns]="memberCols()" [rows]="memberRows()" [caption]="t('cohorts.members')" />
              @if ((members.data()?.members?.length ?? 0) < (members.data()?.total ?? 0)) { <button st-button variant="secondary" type="button" (click)="limit.update(n => n + 200)">{{ t('ana.loadMore') }}</button> }
            </st-analysis-state>
            }
          </section>
        }
      </st-analysis-state>
      }
      <st-confirm-sheet [(open)]="del" [title]="t('cohorts.deleteTitle')" [message]="t('cohorts.deleteMsg', { name: cohort()?.name ?? '' })" [confirmLabel]="t('ana.delete')" [danger]="true" (confirmed)="remove()" />
    </div>
  `,
  styles: [`.form { display: grid; gap: var(--sp-4); } fieldset { border: 0; margin: 0; padding: 0; min-width: 0; } .grow { flex: 1 1 220px; } .err { color: var(--danger-text); margin: 0; }`],
})
export class CohortDetailPage {
  readonly id = input.required<string>();
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);

  protected readonly c = analysis(() => { const p = this.ws.project()?.id; return p ? { p, id: this.id() } : null; }, (r) => this.api.cohort(r.p, r.id), 0);
  protected readonly cohort = this.c.data;
  /** This role may filter by it: without view_personal_data, not by a cohort that points to specific people. */
  protected readonly usable = computed(() => { const co = this.cohort(); return !!co && (this.ws.can('view_personal_data') || !cohortNamesPeople(co)); });
  /** The current filters, with this cohort as the only one. */
  protected readonly filtered = computed(() => { const { notCohort: _, ...rest } = this.filters.params(); return { ...rest, cohort: this.id() }; });
  protected readonly limit = signal(200);
  /** Member ids are personal data: without view_personal_data the list is not requested (the server would refuse it). */
  protected readonly staticDenied = computed(() => roleNotice(this.ws, this.t, 'cohorts.staticDenied'));
  protected readonly membersDenied = computed(() => deniedText(this.t, this.ws.restriction(), 'view_personal_data'));
  protected readonly members = analysis(() => { const p = this.ws.project()?.id; return p && this.ws.can('view_personal_data') ? { p, id: this.id(), n: this.limit() } : null; }, (r) => this.api.members(r.p, r.id, r.n, 0), 0);
  /** Without it the rules and the name are shown but cannot be typed in: no edit could be saved. */
  protected readonly canEdit = computed(() => this.ws.can('manage_cohorts'));
  protected readonly readOnly = computed(() => (this.ws.canWrite() ? deniedText(this.t, this.ws.restriction(), 'manage_cohorts') : this.t('cohorts.readOnly')));
  protected readonly name = signal('');
  protected readonly rules = signal<RulesDraft>(emptyRules());
  protected readonly csv = signal('');
  protected readonly busy = signal(false);
  protected readonly err = signal('');
  protected readonly del = signal(false);
  protected readonly csvIds = computed(() => parseCsvIds(this.csv()));
  protected readonly csvUrl = computed(() => this.api.membersCsvUrl(this.ws.project()?.id ?? '', this.id()));
  protected readonly memberCols = computed(() => [{ key: 'id', label: this.t('funnels.user'), wrap: 'anywhere' as const }]);
  protected readonly memberRows = computed(() => (this.members.data()?.members ?? []).map((id) => ({ id })));
  protected readonly dirty = computed(() => {
    const co = this.cohort();
    return !!co && !!this.name().trim() && (this.name() !== co.name || (co.kind === 'dynamic' ? JSON.stringify(toDefinition(this.rules())) !== JSON.stringify(toDefinition(fromDefinition(co.definition))) : this.csvIds().length > 0));
  });

  private synced = '';

  constructor() {
    warnOnUnsaved(() => this.dirty());
    leaveOnProjectChange(this.ws, () => void this.router.navigate(['/cohorts'], { queryParams: this.filters.params() }));
    // The draft follows what the server holds, but only when that changed (another cohort, a saved edit): a recompute reloads the cohort
    // with the same name and rules, and must not throw away rules being edited.
    effect(() => {
      const co = this.cohort();
      if (!co) return;
      const key = `${co.id}\u0000${co.name}\u0000${JSON.stringify(co.definition)}`;
      if (key === this.synced) return;
      this.synced = key;
      this.name.set(co.name); this.rules.set(fromDefinition(co.definition)); this.csv.set('');
    });
  }

  protected async file(e: Event) { const f = (e.target as HTMLInputElement).files?.[0]; if (f) this.csv.set(await f.text()); }

  private async run(job: (p: string) => Promise<unknown>, ok: string): Promise<void> {
    const p = this.ws.project()?.id;
    if (!p) return;
    this.busy.set(true); this.err.set('');
    try { await job(p); this.toasts.show(ok, 'success'); this.c.reload(); this.members.reload(); } catch (e) { this.err.set(failureText(this.t, e)); } finally { this.busy.set(false); }
  }

  protected save() {
    const co = this.cohort() as Cohort;
    const def = co.kind === 'dynamic' ? toDefinition(this.rules()) : null;
    if (co.kind === 'dynamic' && !def) { this.err.set(this.t('cohorts.needRule')); return; }
    const noValue = def ? ruleWithoutValue(this.rules()) : null;
    if (noValue) { this.err.set(this.t('cohorts.needValue', { key: noValue })); return; }
    return this.run(async (p) => {
      // The rules are sent only when they changed: a role that may not write person-property rules can still rename such a cohort.
      const rulesChanged = !!def && JSON.stringify(def) !== JSON.stringify(toDefinition(fromDefinition(co.definition)));
      if (this.name().trim() !== co.name || rulesChanged) await firstValueFrom(this.api.updateCohort(p, co.id, { name: this.name().trim(), ...(rulesChanged ? { definition: def } : {}) }));
      if (co.kind === 'static' && this.csvIds().length) { await firstValueFrom(this.api.setMembers(p, co.id, { distinctIds: this.csvIds() })); this.csv.set(''); }
    }, this.t('cohorts.saved'));
  }
  protected recompute() { return this.run((p) => firstValueFrom(this.api.recompute(p, this.id())), this.t('cohorts.recomputed')); }
  protected async remove() {
    const p = this.ws.project()?.id;
    if (!p) return;
    try { await firstValueFrom(this.api.deleteCohort(p, this.id())); void this.router.navigate(['/cohorts'], { queryParams: this.filters.params() }); } catch (e) { this.toasts.show(failureText(this.t, e), 'error'); }
  }
}
