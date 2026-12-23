import { ChangeDetectionStrategy, Component, Injectable, computed, inject, input, resource, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, Cohort } from '../core/api-analytics';
import { GlobalFilters } from '../core/filters';
import { I18n } from '../core/i18n';
import { Workspace } from '../core/workspace';
import { Button } from '../ui/button';
import { Option, Select } from '../ui/select';

/** 'on': the view follows the cohort; 'ignored': its data cannot be split by person; 'off': nothing on it to filter (one session, a list of dashboards). */
export type CohortView = 'on' | 'ignored' | 'off';

/** Same rule as the server (cohortNamesPeople in apps/server/src/auth/personal-data.ts): a fixed list of people, or rules on what is known of them. */
export const cohortNamesPeople = (c: Pick<Cohort, 'kind' | 'definition'>): boolean =>
  c.kind === 'static' || (c.definition?.rules ?? []).some((r) => r.type === 'person' || !!r.properties?.length);

/** The project's cohorts, asked for only when the filter panel opens or a link carries a cohort. */
@Injectable({ providedIn: 'root' })
export class CohortChoices {
  private readonly api = inject(AnalyticsApi);
  private readonly ws = inject(Workspace);
  private readonly filters = inject(GlobalFilters);
  private readonly wanted = signal(0);
  private readonly r = resource({
    params: () => { const p = this.ws.project()?.id, f = this.filters.value(); return p && (this.wanted() || f.cohort || f.notCohort) ? { p } : undefined; },
    loader: ({ params }) => firstValueFrom(this.api.cohorts(params.p)),
  });
  /** The panel opens: a cohort may have been created since the last time. */
  open(): void { if (this.wanted() || this.r.hasValue()) this.r.reload(); this.wanted.update((n) => n || 1); }
  retry(): void { this.r.reload(); }
  readonly all = computed<Cohort[] | null>(() => (this.r.hasValue() && Array.isArray(this.r.value()) ? this.r.value()! : null));
  readonly failed = computed(() => !!this.r.error() && !this.r.isLoading());
  /** Those this role may filter by. */
  readonly list = computed(() => (this.all() ?? []).filter((c) => this.ws.can('view_personal_data') || !cohortNamesPeople(c)));
  /** null while unknown, '' when the project has no such cohort. */
  name(id: string): string | null { const all = this.all(); return all ? (all.find((c) => c.id === id)?.name ?? '') : null; }
}

/** The two cohort choices of the shared filter panel. */
@Component({
  selector: 'st-cohort-filter',
  imports: [Select, Button, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view() === 'ignored') { <p class="small muted">{{ t('filters.cohort.unavailable') }}</p> }
    @else if (choices.failed()) {
      <p class="small muted" role="status">{{ t('filters.cohort.failed') }}</p><button st-button size="sm" type="button" (click)="choices.retry()">{{ t('ana.retry') }}</button>
    } @else if (choices.all() && !choices.list().length && !filters.value().cohort && !filters.value().notCohort) {
      <p class="small muted" data-test="no-cohort">{{ choices.all()!.length ? t('filters.cohort.hidden') : t('filters.cohort.none') }}
        @if (!choices.all()!.length && ws.can('manage_cohorts')) { <a routerLink="/cohorts" [queryParams]="filters.params()">{{ t('filters.cohort.create') }}</a> }</p>
    } @else {
      <st-select [options]="options(filters.value().cohort, 'filters.cohort.any')" [value]="filters.value().cohort ?? ''" [disabled]="!choices.all()" (valueChange)="set('cohort', $event)" [label]="t('filters.cohort.in')" />
      <st-select [options]="options(filters.value().notCohort, 'filters.cohort.nobody')" [value]="filters.value().notCohort ?? ''" [disabled]="!choices.all()" (valueChange)="set('notCohort', $event)" [label]="t('filters.cohort.out')" />
    }
  `,
  styles: `:host { display: grid; gap: var(--sp-3); justify-items: stretch; } p { margin: 0; } button { justify-self: start; }`,
})
export class CohortFilter {
  readonly view = input<CohortView>('on');
  protected readonly choices = inject(CohortChoices);
  protected readonly filters = inject(GlobalFilters);
  protected readonly ws = inject(Workspace);
  protected readonly t = inject(I18n).t;
  /** The choices, plus the current one when it is not among them (deleted cohort, or one this role may not use): it stays visible and can be removed. */
  protected options(current: string | null | undefined, none: string): Option[] {
    const list = this.choices.list().map((c) => ({ value: c.id, label: c.name })).sort((a, b) => a.label.localeCompare(b.label));
    const extra = current && !list.some((o) => o.value === current) ? [{ value: current, label: this.choices.name(current) || this.t(this.choices.all() ? 'filters.cohort.gone' : 'filters.cohort.loading') }] : [];
    return [{ value: '', label: this.t(none) }, ...list, ...extra];
  }
  /** In and out of the same cohort is nobody: the last choice wins. */
  protected set(key: 'cohort' | 'notCohort', id: string): void {
    const other = key === 'cohort' ? 'notCohort' : 'cohort', f = this.filters.value();
    void this.filters.set({ [key]: id || null, ...(id && f[other] === id ? { [other]: null } : {}) });
  }
}

/** One line above the page naming the cohort that filters it: someone who arrives by a link must not read a part for the whole. */
@Component({
  selector: 'st-cohort-note',
  imports: [Button],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view() !== 'off' && (filters.value().cohort || filters.value().notCohort)) {
      <div class="note small" role="status" data-test="cohort-note">
        <span>{{ text() }}</span>
        <button st-button variant="ghost" size="sm" type="button" (click)="filters.set({ cohort: null, notCohort: null })">{{ t('filters.cohort.clear') }}</button>
      </div>
    }
  `,
  styles: `
    .note { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1) var(--sp-3); margin: var(--sp-2) max(var(--sp-5), calc((100% - 1120px) / 2 + var(--sp-5))) 0; padding: var(--sp-1) var(--sp-2) var(--sp-1) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    span { flex: 1 1 12rem; min-width: 0; overflow-wrap: anywhere; }
    @media (max-width: 640px) { .note { margin-inline: var(--sp-4); } }
  `,
})
export class CohortNote {
  readonly view = input<CohortView>('on');
  private readonly choices = inject(CohortChoices);
  protected readonly filters = inject(GlobalFilters);
  protected readonly t = inject(I18n).t;
  protected readonly text = computed(() => {
    if (this.view() === 'ignored') return this.t('filters.cohort.ignored');
    const { cohort, notCohort } = this.filters.value();
    const ids = [cohort, notCohort].filter((x): x is string => !!x);
    if (ids.some((id) => this.choices.name(id) === '')) return this.t('filters.cohort.goneNote');
    const name = (id: string) => this.choices.name(id) ?? '…';
    if (cohort && notCohort) return this.t('filters.cohort.noteBoth', { a: name(cohort), b: name(notCohort) });
    return cohort ? this.t('filters.cohort.noteIn', { a: name(cohort) }) : this.t('filters.cohort.noteOut', { b: name(notCohort!) });
  });
}
