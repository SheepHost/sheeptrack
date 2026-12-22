import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Cohort } from '../../core/api-analytics';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, SegmentedControl, Sheet, Table } from '../../ui';
import { analysis, failureText } from '../analytics-shared/analysis';
import { AnalysisState } from '../analytics-shared/parts';
import { CohortRules } from './cohort-rules';
import { RulesDraft, emptyRules, parseCsvIds, ruleWithoutValue, toDefinition } from './cohorts.logic';
import { HelpLink } from '../help/help-link';
import { ProjectGate } from '../observe/project-gate';

/** Cohorts list + creation (dynamic rules or static CSV import). */
@Component({
  selector: 'st-cohorts-page',
  imports: [ProjectGate, HelpLink, AnalysisState, Table, Button, Badge, Sheet, SegmentedControl, CohortRules, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head"><h1>{{ t('nav.cohorts') }}</h1><st-help-link view="cohorts" />@if (ws.can('manage_cohorts') && a.data()?.length !== 0) { <button st-button variant="primary" type="button" (click)="openNew()">{{ t('cohorts.new') }}</button> }</div>
      <st-analysis-state [loading]="a.loading()" [error]="a.error()" [hasData]="!!a.data()" [empty]="a.data()?.length === 0" [emptyTitle]="t('cohorts.none')" [emptyText]="t('cohorts.noneText')" (retry)="a.reload()">
        @if (ws.can('manage_cohorts')) { <button empty-action st-button variant="primary" type="button" (click)="openNew()">{{ t('cohorts.new') }}</button> }
        <st-table [columns]="cols()" [rows]="a.data() ?? []" [caption]="t('nav.cohorts')">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('name') { <a [routerLink]="['/cohorts', row.id]" [queryParams]="filters.params()">{{ row.name }}</a> }
              @case ('kind') { <st-badge [tone]="row.kind === 'dynamic' ? 'primary' : 'neutral'">{{ t('cohorts.kind.' + row.kind) }}</st-badge> }
              @case ('memberCount') { <span class="num">{{ i18n.number(row.memberCount ?? 0) }}</span> }
              @case ('lastComputedAt') { {{ row.lastComputedAt ? i18n.date(row.lastComputedAt) : '-' }} }
              @default { {{ row[col.key] }} }
            }
          </ng-template>
        </st-table>
      </st-analysis-state>

      <st-sheet [(open)]="sheet" [title]="t('cohorts.new')">
        <div class="form">
          <label class="field"><span>{{ t('ana.name') }}</span><input class="f" maxlength="100" [value]="name()" (input)="name.set($any($event.target).value)" /></label>
          <st-segmented [options]="kinds()" [value]="kind()" [label]="t('cohorts.kind')" (valueChange)="kind.set($any($event))" />
          @if (kind() === 'dynamic') { <st-cohort-rules [(value)]="rules" /> }
          @else {
            <label class="field"><span>{{ t('cohorts.csvFile') }}</span><input class="f" type="file" accept=".csv,text/csv,text/plain" (change)="file($event)" /></label>
            <label class="field"><span>{{ t('cohorts.csvPaste') }}</span><textarea class="f" rows="5" [value]="csv()" (input)="csv.set($any($event.target).value)" placeholder="distinct_id&#10;user_1&#10;user_2"></textarea></label>
            <p class="small muted">{{ t('cohorts.csvCount', { n: ids().length }) }}</p>
          }
          @if (err()) { <p class="err" role="alert">{{ err() }}</p> }
        </div>
        <ng-container sheet-actions>
          <button st-button variant="ghost" type="button" (click)="sheet.set(false)">{{ t('ana.cancel') }}</button>
          <button st-button variant="primary" type="button" [loading]="busy()" [disabled]="!valid()" (click)="create()">{{ t('ana.save') }}</button>
        </ng-container>
      </st-sheet>
    </div></st-project-gate>
  `,
  styles: [`.form { display: grid; gap: var(--sp-3); } .err { color: var(--danger-text); margin: 0; } textarea.f { padding-block: var(--sp-2); font-family: var(--font-mono); }`],
})
export class CohortsPage {
  protected readonly t = inject(I18n).t;
  protected readonly i18n = inject(I18n);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  private readonly api = inject(AnalyticsApi);
  private readonly router = inject(Router);

  protected readonly a = analysis(() => this.ws.project()?.id ?? null, (p) => this.api.cohorts(p), 0);
  protected readonly cols = computed(() => [
    { key: 'name', label: this.t('ana.name') }, { key: 'kind', label: this.t('cohorts.kind') },
    { key: 'memberCount', label: this.t('cohorts.members'), num: true }, { key: 'lastComputedAt', label: this.t('cohorts.computed'), nowrap: true },
  ]);
  /** A fixed list of ids is personal data: a custom role without view_personal_data only gets rule-based cohorts (the server refuses the list). */
  protected readonly kinds = computed(() => [{ value: 'dynamic', label: this.t('cohorts.kind.dynamic') },
    ...(this.ws.can('view_personal_data') ? [{ value: 'static', label: this.t('cohorts.kind.static') }] : [])]);

  protected readonly sheet = signal(false);
  protected readonly name = signal('');
  protected readonly kind = signal<'dynamic' | 'static'>('dynamic');
  protected readonly rules = signal<RulesDraft>(emptyRules());
  protected readonly csv = signal('');
  protected readonly busy = signal(false);
  protected readonly err = signal('');
  protected readonly ids = computed(() => parseCsvIds(this.csv()));
  protected readonly valid = computed(() => !!this.name().trim() && (this.kind() === 'dynamic' ? !!toDefinition(this.rules()) : this.ids().length > 0));

  protected openNew() { this.name.set(''); this.rules.set(emptyRules()); this.csv.set(''); this.err.set(''); this.sheet.set(true); }
  protected go(c: Cohort) { void this.router.navigate(['/cohorts', c.id], { queryParams: this.filters.params() }); }
  protected async file(e: Event) { const f = (e.target as HTMLInputElement).files?.[0]; if (f) this.csv.set(await f.text()); }

  protected async create(): Promise<void> {
    const p = this.ws.project()?.id;
    if (!p) return;
    const noValue = this.kind() === 'dynamic' ? ruleWithoutValue(this.rules()) : null;
    if (noValue) { this.err.set(this.t('cohorts.needValue', { key: noValue })); return; }
    this.busy.set(true); this.err.set('');
    try {
      const c = await firstValueFrom(this.api.createCohort(p, this.kind() === 'dynamic'
        ? { name: this.name().trim(), kind: 'dynamic', definition: toDefinition(this.rules())! }
        : { name: this.name().trim(), kind: 'static', distinctIds: this.ids() }));
      this.sheet.set(false);
      this.go(c);
    } catch (e) { this.err.set(failureText(this.t, e)); } finally { this.busy.set(false); }
  }
}
