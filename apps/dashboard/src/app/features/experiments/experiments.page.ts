import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Plus } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { Experiment, ExperimentsApi, FlagRow, FlagsApi } from '../../core/api-product';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { I18n } from '../../core/i18n';
import { Badge, Button, Column, EmptyState, Icon, Input, SegmentedControl, Select, Sheet, Table, Toasts } from '../../ui';
import { ExpEstimate } from './exp-estimate';
import { CopiedFlag, ExpFlagCopy } from './exp-flag-copy';
import { ExpForm, buildExperiment, emptyExpForm, isMultivariate } from './exp.model';
import { HelpLink } from '../help/help-link';
import { ProjectGate } from '../observe/project-gate';
import { errorMessage } from '../analytics-shared/analysis';
import { RevenueGoal } from '../revenue/revenue-goal';

/** Running is the one live state (teal dot); drafts and stopped experiments stay neutral. */
export const statusTone = (s: string) => (s === 'running' ? 'success' : 'neutral') as 'success' | 'neutral';

@Component({
  selector: 'st-experiments-page',
  imports: [ProjectGate, ExpEstimate, ExpFlagCopy, RouterLink, HelpLink, Badge, Button, EmptyState, Icon, Input, SegmentedControl, Select, Sheet, Table, RevenueGoal],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('exp.title') }}</h1><st-help-link view="experiments" />
        @if (ws.can('manage_experiments') && (loading() || rows().length)) { <button st-button variant="primary" type="button" (click)="openNew()"><st-icon [icon]="plus" [size]="16" /> {{ t('exp.new') }}</button> }
      </div>
      @if (failed()) {
        <st-empty-state [title]="t('exp.loadError')"><button st-button type="button" (click)="load()">{{ t('exp.retry') }}</button></st-empty-state>
      } @else if (!loading() && !rows().length) {
        <st-empty-state [title]="t('exp.empty')" [description]="t('exp.emptyHint')" [help]="'experiences'">@if (ws.can('manage_experiments')) { <button st-button variant="primary" type="button" (click)="openNew()">{{ t('exp.new') }}</button> }</st-empty-state>
      } @else {
        <st-table [columns]="columns()" [rows]="rows()" [loading]="loading()" [caption]="t('exp.title')" [clickable]="true" (rowClick)="open($event)">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('name') { <strong class="nm">{{ row.name }}</strong> }
              @case ('flag') { <span class="fl"><span class="mono small">{{ row.flag?.key ?? '-' }}</span>@if (row.flag) { <st-badge>{{ row.flag.environment }}</st-badge> }</span> }
              @case ('status') { <st-badge [tone]="tone(row.status)">{{ t('exp.status.' + row.status) }}</st-badge> }
              @case ('goal') { <span class="small">{{ row.goal.kind === 'event' ? row.goal.event : row.goal.kind === 'revenue' ? t('exp.goal.revenueIn', { c: row.goal.revenue?.currency ?? '' }) : t('exp.goal.funnelN', { n: row.goal.steps?.length ?? 0 }) }}</span> }
              @case ('startedAt') { <span class="small muted">{{ row.startedAt ? i18n.date(row.startedAt) : '-' }}</span> }
            }
          </ng-template>
        </st-table>
      }
    </div></st-project-gate>

    <st-sheet [(open)]="creating" [title]="t('exp.new')">
      <form class="stack" id="exp-form" (submit)="$event.preventDefault(); create()" novalidate>
        <st-input [label]="t('exp.name')" [value]="form().name" [error]="err('name')" (valueChange)="set({ name: $event })" [required]="true" />
        <st-select [label]="t('exp.flag')" [options]="flagOptions()" [value]="form().flagId" (valueChange)="set({ flagId: $event })" />
        @if (err('flagId'); as e) { <p class="err small" role="alert">{{ e }}</p> }
        @if (selected(); as f) {
          <p class="small muted">{{ t('exp.split') }} @for (v of f.variants; track v.key) { <span class="mono">{{ v.key }} {{ v.weight }}{{ i18n.pctSign() }}</span>&nbsp; }</p>
          @if (!f.active) { <p class="small warn">{{ t('exp.flagOff') }}</p> }
        }
        @if (copied(); as c) {
          @if (c.flag.id === form().flagId) { <p class="small notice" role="status">{{ t('exp.copy.done', { from: c.from, key: c.flag.key, variant: c.flag.variants![1].key }) }}</p> }
        }
        @if (flagsFailed()) {
          <p class="err small" role="alert">{{ t('exp.flagsError') }}</p>
          <div><button st-button type="button" (click)="load()">{{ t('exp.retry') }}</button></div>
        } @else if (!loading() && !flags().length) {
          <p class="small muted">{{ t('exp.noFlag') }} <a routerLink="/flags" [queryParams]="filters.params()">{{ t('exp.noFlagLink') }}</a></p>
        } @else if (flags().length) {
          @if (!multi().length) { <p class="small muted">{{ t('exp.noMultivariate') }}</p> }
          @if (creating()) { <st-exp-flag-copy [project]="project()" [flags]="flags()" (created)="useCopy($event)" /> }
        }
        <st-segmented [label]="t('exp.goal')" [options]="goals()" [value]="form().kind" (valueChange)="set({ kind: $any($event) })" />
        @if (form().kind === 'event') {
          <st-input [label]="t('exp.goal.event')" [value]="form().event" [error]="err('event')" (valueChange)="set({ event: $event })" placeholder="purchase" />
        } @else if (form().kind === 'revenue') {
          <st-revenue-goal [currency]="form().currency" [error]="err('currency')" (currencyChange)="set({ currency: $event })" />
        } @else {
          <label class="stack"><span class="small">{{ t('exp.goal.steps') }}</span>
            <textarea class="f mono" rows="4" [value]="form().steps" (input)="set({ steps: $any($event.target).value })"></textarea></label>
          @if (err('steps'); as e) { <p class="err small" role="alert">{{ e }}</p> }
        }
        <div class="row pair">
          <st-input [label]="t('exp.duration')" inputmode="numeric" [value]="form().durationDays" [error]="err('durationDays')" (valueChange)="set({ durationDays: $event })" />
          <st-input [label]="t('exp.mde')" inputmode="decimal" [value]="form().mde" [error]="err('mde')" (valueChange)="set({ mde: $event })" />
        </div>
        @if (creating() && form().kind !== 'revenue') { <st-exp-estimate [project]="project()" [form]="form()" (baselineChange)="set({ baseline: $event })" /> }
        <st-input [label]="t('exp.hypothesis')" [value]="form().hypothesis" (valueChange)="set({ hypothesis: $event })" />
        @if (serverError(); as e) { <p class="err small" role="alert">{{ e }}</p> }
      </form>
      <ng-container sheet-actions>
        <button st-button type="button" (click)="creating.set(false)">{{ t('common.cancel') }}</button>
        <button st-button variant="primary" type="submit" form="exp-form" [loading]="saving()">{{ t('exp.create') }}</button>
      </ng-container>
    </st-sheet>
  `,
  styles: `
    .err { color: var(--danger-text); animation: st-fade-in var(--dur-fast) var(--ease); }
    .warn { color: var(--warning-text); }
    .notice { padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); overflow-wrap: anywhere; }
    .row > * { flex: 1 1 120px; }
    /* the two fields line up by their first line: an error message under one of them does not move the other */
    .pair { align-items: start; }
    .fl { display: inline-flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1) var(--sp-2); }
    .nm { display: inline-block; min-width: min(16ch, 40vw); }
  `,
})
export class ExperimentsPage {
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(ExperimentsApi);
  private readonly flagsApi = inject(FlagsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly plus = Plus;
  protected readonly tone = statusTone;
  protected readonly rows = signal<Experiment[]>([]);
  protected readonly flags = signal<FlagRow[]>([]);
  protected readonly loading = signal(true);
  /** The flags alone failed: the list of experiments stays, the dialog says why it offers no flag. */
  protected readonly flagsFailed = signal(false);
  /** The two-version copy made in this dialog, to tell what changes in the code. */
  protected readonly copied = signal<CopiedFlag | null>(null);
  protected readonly failed = signal(false);
  protected readonly creating = signal(false);
  protected readonly saving = signal(false);
  protected readonly form = signal<ExpForm>(emptyExpForm());
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly serverError = signal('');
  protected readonly multi = computed(() => this.flags().filter((f) => isMultivariate(f.variants)));
  protected readonly selected = computed(() => this.multi().find((f) => f.id === this.form().flagId) ?? null);
  protected readonly flagOptions = computed(() => [{ value: '', label: '-' }, ...this.multi().map((f) => ({ value: f.id, label: `${f.key} (${f.environment})` }))]);
  protected readonly goals = computed(() => [{ value: 'event', label: this.t('exp.goal.event') }, { value: 'funnel', label: this.t('exp.goal.funnel') }, { value: 'revenue', label: this.t('exp.goal.revenue') }]);
  /** On phones the goal and the start date give way to the name. */
  protected readonly columns = computed<Column[]>(() => ['name', 'flag', 'status', 'goal', 'startedAt'].map((key) =>
    ({ key, label: this.t('exp.col.' + key), ...(key === 'goal' || key === 'startedAt' ? { narrow: 'hide' as const } : {}) })));

  constructor() { effect(() => { if (this.filters.value().project) untracked(() => void this.load()); }); }

  protected async load(): Promise<void> {
    const p = this.filters.value().project;
    if (!p) return;
    this.loading.set(true); this.failed.set(false); this.flagsFailed.set(false);
    const stale = () => this.filters.value().project !== p;
    try {
      const [rows, flags] = await Promise.all([firstValueFrom(this.api.list(p)), this.flagsApi.listAll(p, {}).then((r) => r.rows).catch(() => { if (!stale()) this.flagsFailed.set(true); return [] as FlagRow[]; })]);
      if (stale()) return;
      this.rows.set(rows); this.flags.set(flags);
    } catch { if (!stale()) this.failed.set(true); } finally { if (!stale()) this.loading.set(false); }
  }

  protected open(e: Experiment): void { void this.router.navigate(['/experiments', e.id], { queryParams: this.filters.params() }); }
  protected openNew(): void { this.form.set(emptyExpForm()); this.errors.set({}); this.serverError.set(''); this.copied.set(null); this.creating.set(true); }
  /** A rate typed for one goal says nothing about another: changing what is measured forgets it. */
  protected set(p: Partial<ExpForm>): void {
    const moved = 'flagId' in p || 'kind' in p || 'event' in p || 'steps' in p;
    this.form.update((f) => ({ ...f, ...(moved ? { baseline: '' } : {}), ...p }));
  }
  protected readonly project = computed(() => this.filters.value().project ?? '');
  protected useCopy(c: CopiedFlag): void {
    this.flags.update((all) => (all.some((f) => f.id === c.flag.id) ? all : [...all, c.flag]));
    this.copied.set(c);
    this.set({ flagId: c.flag.id });
  }
  protected err(k: string): string { const e = this.errors()[k]; return e ? this.t('exp.err.' + e) : ''; }

  protected async create(): Promise<void> {
    const p = this.filters.value().project, { body, errors } = buildExperiment(this.form());
    this.errors.set(errors);
    if (!p || !body || this.saving()) return; // Enter then click would create it twice
    this.saving.set(true); this.serverError.set('');
    try {
      const e = await firstValueFrom(this.api.create(p, body));
      this.creating.set(false);
      this.toasts.show(this.t('exp.created'), 'success');
      await this.router.navigate(['/experiments', e.id], { queryParams: this.filters.params() });
    } catch (e) {
      this.serverError.set(errorMessage(e, this.t('exp.saveFailed')));
    } finally { this.saving.set(false); }
  }
}
