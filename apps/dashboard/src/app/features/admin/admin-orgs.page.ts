import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { BehaviorSubject, EMPTY, catchError, combineLatest, distinctUntilChanged, firstValueFrom, map, switchMap, tap } from 'rxjs';
import { I18n } from '../../core/i18n';
import { ArrowDown, ArrowUp } from 'lucide-angular';
import { Badge, Button, EmptyState, Icon, Input, Option, Select, Skeleton } from '../../ui';
import { LoadError } from '../observe/load-error';
import { AdminApi, AdminOrgPage, AdminOrgRow, OrgSort } from './admin.api';
import { BILLING_STATUSES, PAGE_SIZES, formatBytes, pageCount, paramsFromQuery, queryFromParams, rangeOf, usageLines } from './admin.logic';
import { errorText, subscriptionTone } from './admin-common';

const SEARCH_DELAY_MS = 300;

/**
 * Every organization of the instance: search, filters, sortable columns, pages. The state lives in the address (a reload, a shared link or
 * Back lands on the same view); only the latest answer is ever shown, an older one that arrives late is dropped.
 */
@Component({
  selector: 'st-admin-orgs',
  imports: [Badge, Button, EmptyState, Icon, Input, LoadError, RouterLink, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="orgs-title">
      <h2 id="orgs-title">{{ t('admin.tab.organizations') }}</h2>
      <form class="filters" role="search" (submit)="$event.preventDefault()">
        <st-input class="grow" type="search" [label]="t('admin.orgs.search')" [placeholder]="t('admin.orgs.searchHint')" [value]="text()" (valueChange)="onSearch($event)" />
        <st-select [label]="t('admin.col.status')" [options]="statusOptions()" [value]="query().status" (valueChange)="patch({ status: $event })" />
        <st-select [label]="t('admin.col.plan')" [options]="planOptions()" [value]="query().planId" (valueChange)="patch({ planId: $event })" />
        <st-select [label]="t('admin.col.billing')" [options]="billingOptions()" [value]="query().billingStatus" (valueChange)="patch({ billingStatus: $event })" />
        @if (filtered()) { <button st-button type="button" size="sm" (click)="reset()">{{ t('admin.orgs.reset') }}</button> }
      </form>

      @if (error()) {
        <st-load-error [message]="error()" (retry)="reload()" />
      } @else if (!page()) {
        <st-skeleton [loading]="true" [lines]="8" />
      } @else {
        <div class="status small muted" role="status" aria-live="polite" [class.stale]="loading()" data-test="range">
          {{ rangeText() }}
        </div>
        @if (page()!.items.length) {
          <div class="scroll" tabindex="0" [attr.aria-label]="t('admin.tab.organizations')" [attr.aria-busy]="loading() || null" [class.stale]="loading()">
            <table>
              <caption class="sr-only">{{ t('admin.tab.organizations') }}</caption>
              <thead>
                <tr>
                  @for (c of cols; track c.key) {
                    <th scope="col" [class.num]="c.num" [attr.aria-sort]="ariaSort(c.sort)">
                      @if (c.sort) {
                        <button type="button" class="sort" (click)="sortBy(c.sort)">{{ t('admin.col.' + c.key) }}<span aria-hidden="true" class="arrow">@if (arrow(c.sort); as a) { <st-icon [icon]="a" [size]="14" /> }</span></button>
                      } @else { {{ t('admin.col.' + c.key) }} }
                    </th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (o of page()!.items; track o.id) {
                  <tr [attr.data-test]="'org-row'">
                    <td class="name">
                      <a [routerLink]="['/admin/organizations', o.id]" [queryParams]="{ from: fromParam() }">{{ o.name }}</a>
                      @if (o.deletionScheduledAt) { <st-badge tone="danger">{{ t('admin.org.deleting') }}</st-badge> }
                    </td>
                    <td class="nw">{{ o.plan?.name ?? t('admin.noPlan') }}</td>
                    <td class="nw"><st-badge [tone]="o.status === 'active' ? 'success' : 'warning'">{{ t('admin.status.' + o.status) }}</st-badge></td>
                    <td class="nw"><st-badge [tone]="tone(o.billingStatus)">{{ t('admin.billing.' + o.billingStatus) }}</st-badge>@if (o.cancelAtPeriodEnd) { <span class="muted small"> {{ t('admin.org.endsSoon') }}</span> }</td>
                    @for (u of usage(o); track u.key) {
                      <td class="num" [class.warn]="u.tone === 'warn'" [class.over]="u.tone === 'danger'" [attr.data-test]="'usage-' + u.key">
                        {{ amount(u.key, u.used) }}<span class="muted"> / {{ u.limit === null ? t('admin.noLimit') : amount(u.key, u.limit) }}</span>
                      </td>
                    }
                    <td class="num">{{ i18n.number(o.projects) }}</td>
                    <td class="num">{{ i18n.number(o.members) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          <nav class="pager" [attr.aria-label]="t('admin.pager')">
            <st-select [label]="t('admin.pager.size')" [options]="sizeOptions" [value]="'' + query().pageSize" (valueChange)="patch({ pageSize: +$event })" />
            <span class="grow"></span>
            <span class="muted small num" data-test="page-of">{{ t('admin.pager.of', { page: query().page, pages: pages() }) }}</span>
            <button st-button size="sm" type="button" [disabled]="query().page <= 1" (click)="go(query().page - 1)">{{ t('admin.pager.prev') }}</button>
            <button st-button size="sm" type="button" [disabled]="query().page >= pages()" (click)="go(query().page + 1)">{{ t('admin.pager.next') }}</button>
          </nav>
        } @else {
          <st-empty-state [title]="filtered() ? t('admin.orgs.noMatch') : t('admin.orgs.none')" [description]="filtered() ? t('admin.orgs.noMatchText') : t('admin.orgs.noneText')">
            @if (filtered()) { <button st-button type="button" (click)="reset()">{{ t('admin.orgs.reset') }}</button> }
          </st-empty-state>
        }
      }
    </section>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    .filters { display: flex; flex-wrap: wrap; gap: var(--sp-3); align-items: end; } .filters > * { max-width: 100%; min-width: 0; } .grow { flex: 1 1 14rem; min-width: 0; }
    /* position: relative clips the sr-only spans inside; the right shadow tells more columns are there */
    .scroll { --cover: var(--surface); overflow-x: auto; position: relative;
      background:
        linear-gradient(to left, var(--cover) 40%, transparent) right / 2.5rem 100% no-repeat local,
        radial-gradient(farthest-side at 100% 50%, var(--sh-c), transparent) right / 0.75rem 100% no-repeat scroll; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-14, var(--fs-15)); }
    /* the organisation name stays in view while the usage columns scroll */
    th:first-child, td.name { position: sticky; left: 0; z-index: 1; background: var(--surface); box-shadow: 1px 0 0 var(--border); }
    td.nw { white-space: nowrap; }
    .filters st-select { flex: 1 1 9rem; }
    th { text-align: left; font-size: var(--fs-13); font-weight: 500; color: var(--text-2); padding: var(--sp-1) var(--sp-3); border-bottom: 1px solid var(--border); white-space: nowrap; }
    td { padding: var(--sp-3); border-bottom: 1px solid var(--border); vertical-align: middle; } tr:last-child td { border-bottom: 0; }
    :is(th, td):first-child { padding-left: 0; } :is(th, td):last-child { padding-right: 0; }
    .num { text-align: right; white-space: nowrap; } td.name { min-width: 12rem; overflow-wrap: anywhere; display: table-cell; }
    @media (max-width: 720px) { td.name { min-width: 8rem; } } td.name st-badge { margin-left: var(--sp-2); }
    .sort { all: unset; box-sizing: border-box; display: inline-flex; gap: var(--sp-1); align-items: center; min-height: var(--hit); cursor: pointer; font: inherit; color: inherit; border-radius: var(--r-control); padding: 0 var(--sp-1); }
    .sort:hover { color: var(--text); } .sort:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; } .arrow { display: inline-block; width: 1ch; }
    th[aria-sort] .sort { color: var(--text); }
    .warn { color: var(--warning); } .over { color: var(--danger-text); font-weight: 600; }
    .stale { opacity: .6; transition: opacity var(--dur-fast) var(--ease); }
    .pager { display: flex; flex-wrap: wrap; gap: var(--sp-3); align-items: end; } .pager .grow { flex: 1; }
    .pager > span { align-self: center; }
  `,
})
export class AdminOrgsPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly cols: { key: string; sort?: OrgSort; num?: boolean }[] = [
    { key: 'name', sort: 'name' }, { key: 'plan', sort: 'plan' }, { key: 'status', sort: 'status' }, { key: 'billing', sort: 'billingStatus' },
    { key: 'events', num: true }, { key: 'replays', num: true }, { key: 'storage', num: true },
    { key: 'projects', sort: 'projects', num: true }, { key: 'members', sort: 'members', num: true },
  ];
  protected readonly sizeOptions: Option[] = PAGE_SIZES.map((n) => ({ value: String(n), label: String(n) }));
  protected readonly query = signal(queryFromParams({}));
  protected readonly text = signal('');
  protected readonly page = signal<AdminOrgPage | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal('');
  private readonly plans = signal<{ id: string; name: string }[]>([]);
  private readonly reload$ = new BehaviorSubject(0);
  private searchTimer: ReturnType<typeof setTimeout> | undefined;
  private typing = false;
  protected readonly icons = { asc: ArrowUp, desc: ArrowDown };
  protected readonly tone = subscriptionTone;

  protected readonly pages = computed(() => pageCount(this.page()?.total ?? 0, this.query().pageSize));
  /** The list state, so the sheet's "back to the list" returns to the same search, filters and page. */
  protected readonly fromParam = computed(() => {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(paramsFromQuery(this.query()))) if (v !== null && v !== undefined) sp.set(k, String(v));
    return sp.toString() || null;
  });
  protected readonly filtered = computed(() => { const q = this.query(); return !!(q.q || q.status || q.planId || q.billingStatus); });
  protected readonly rangeText = computed(() => {
    const p = this.page();
    if (!p) return '';
    const r = rangeOf(p.page, p.pageSize, p.total, p.items.length);
    return p.total === 0 ? this.t('admin.orgs.count0') : this.t('admin.orgs.range', { from: this.i18n.number(r.from), to: this.i18n.number(r.to), total: this.i18n.number(p.total) });
  });
  protected readonly statusOptions = computed<Option[]>(() => [{ value: '', label: this.t('admin.all') }, ...['active', 'suspended', 'deleting'].map((v) => ({ value: v, label: this.t(`admin.statusFilter.${v}`) }))]);
  protected readonly billingOptions = computed<Option[]>(() => [{ value: '', label: this.t('admin.all') }, ...BILLING_STATUSES.map((v) => ({ value: v, label: this.t(`admin.billing.${v}`) }))]);
  protected readonly planOptions = computed<Option[]>(() => [{ value: '', label: this.t('admin.all') }, { value: 'none', label: this.t('admin.noPlan') }, ...this.plans().map((p) => ({ value: p.id, label: p.name }))]);

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.searchTimer));
    firstValueFrom(this.api.plans()).then((p) => this.plans.set(p.map(({ id, name }) => ({ id, name }))), () => undefined);
    combineLatest([this.route.queryParams.pipe(map(queryFromParams), distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b))), this.reload$])
      .pipe(
        // The search box follows the address (Back, a link, reset), except while the operator is typing: the keys must not be overwritten.
        tap(([q]) => { this.query.set(q); if (!this.typing) this.text.set(q.q); this.loading.set(true); }),
        // switchMap: a slow answer to an older query is cancelled, it can never replace the newest one.
        switchMap(([q]) => this.api.orgs(q).pipe(
          tap((p) => this.onPage(p, q.page)),
          catchError((e) => { this.loading.set(false); const msg = errorText(this.t, e, 'admin.err.load'); this.error.set(msg); return EMPTY; }),
        )),
        takeUntilDestroyed(this.destroyRef),
      ).subscribe();
  }

  private onPage(p: AdminOrgPage, asked: number) {
    this.error.set(''); this.loading.set(false);
    // A page past the end (rows were removed, an old link): go to the last one instead of showing an empty list.
    const last = pageCount(p.total, p.pageSize);
    if (!p.items.length && p.total > 0 && asked > last) { void this.router.navigate([], { queryParams: paramsFromQuery({ ...this.query(), page: last }), queryParamsHandling: 'merge', replaceUrl: true }); return; }
    this.page.set(p);
  }

  protected reload() { this.error.set(''); this.reload$.next(this.reload$.value + 1); }

  private navigate(q: ReturnType<typeof queryFromParams>, replace = false) {
    void this.router.navigate([], { relativeTo: this.route, queryParams: paramsFromQuery(q), queryParamsHandling: 'merge', replaceUrl: replace });
  }
  /** Changing a filter, the sort or the page size goes back to the first page. */
  protected patch(change: Partial<ReturnType<typeof queryFromParams>>) { this.navigate({ ...this.query(), ...change, page: 1 }); }
  protected go(page: number) { this.navigate({ ...this.query(), page: Math.min(Math.max(1, page), this.pages()) }); }
  protected reset() { clearTimeout(this.searchTimer); this.typing = false; this.navigate({ ...queryFromParams({}), pageSize: this.query().pageSize, sort: this.query().sort, dir: this.query().dir }); }

  protected onSearch(v: string) {
    this.text.set(v); this.typing = true;
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => { this.typing = false; if (v.trim() !== this.query().q) this.navigate({ ...this.query(), q: v.trim(), page: 1 }, true); }, SEARCH_DELAY_MS);
  }

  protected sortBy(sort: OrgSort) {
    const q = this.query();
    this.navigate({ ...q, sort, dir: q.sort === sort ? (q.dir === 'asc' ? 'desc' : 'asc') : sort === 'createdAt' || sort === 'members' || sort === 'projects' ? 'desc' : 'asc', page: 1 });
  }
  protected ariaSort(sort?: OrgSort): 'ascending' | 'descending' | null { return sort && this.query().sort === sort ? (this.query().dir === 'asc' ? 'ascending' : 'descending') : null; }
  protected arrow(sort: OrgSort) { return this.query().sort === sort ? (this.query().dir === 'asc' ? this.icons.asc : this.icons.desc) : null; }

  protected usage(o: AdminOrgRow) { return usageLines(o.usage, o.limits); }
  protected amount(key: string, n: number) { return key === 'replay_bytes' ? formatBytes(this.i18n.lang(), n) : this.i18n.number(n); }
}
