import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { map } from 'rxjs';
import { Bounds, EventRow, ObserveApi, PropFilter, rangeBounds } from '../../core/api-observe';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, Column, Input, Select, Sheet, Table } from '../../ui';
import { Autocomplete, debounce } from '../observe/autocomplete';
import { LoadError } from '../observe/load-error';
import { OPS, needsValue, parseEventFilters, propEntries, serializeEventFilters, toEventsQuery } from './events.logic';
import { ProjectGate } from '../observe/project-gate';
import { funnelLink } from '../funnels/funnels.logic';
import { trendLink } from '../insights/insights.logic';
import { WIDE_FILTERS, everReceived } from '../observe/ever-received';
import { HelpLink } from '../help/help-link';
import { removeAt } from '../../core/list';

/** Event explorer (FR-ANA-01): filter by name / properties / user / session, cursor pagination, names and properties autocompleted. */
@Component({
  selector: 'st-events-page',
  imports: [HelpLink, ProjectGate, Autocomplete, Badge, Button, Input, LoadError, RouterLink, Select, Sheet, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate capability="view_personal_data">@if (ws.can('view_personal_data')) {<div class="page">
      <div class="page-head">
        <h1>{{ t('nav.events') }}</h1><st-help-link view="events" />
        <a st-button routerLink="/events/live" [queryParams]="global.params()">{{ t('events.live') }}</a>
      </div>

      <!-- Phones: the filter form is a screen and a half tall; it folds behind this chip so the events come first. -->
      <button class="chip form-toggle" type="button" [attr.aria-expanded]="formOpen()" aria-controls="ev-filters" (click)="formOpen.set(!formOpen())">
        {{ t('sessions.filters') }}@if (activeFilters()) { <st-badge tone="primary">{{ activeFilters() }}</st-badge> }
      </button>
      <form id="ev-filters" class="card form" [class.folded]="!formOpen()" (submit)="apply($event)">
        <div class="fields">
          <st-autocomplete [label]="t('events.name')" [(value)]="name" [options]="names()" (typed)="suggestNames()" />
          <st-input [label]="t('events.user')" [(value)]="user" />
          <st-input [label]="t('events.session')" [(value)]="session" />
        </div>
        <fieldset class="prop">
          <legend>{{ t('events.property') }}</legend>
          <div class="fields">
            <st-autocomplete [label]="t('events.propKey')" [(value)]="propKey" [options]="keys()" (typed)="suggestValues()" />
            <st-select [options]="opOptions()" [(value)]="propOp" [label]="t('events.propOp')" />
            <st-autocomplete [label]="t('events.propValue')" [(value)]="propValue" [options]="values()" (typed)="suggestValues()" />
            <div class="add"><button st-button type="button" (click)="addProp()" [disabled]="!canAddProp()">{{ t('events.addProp') }}</button></div>
          </div>
          @if (props().length) {
            <ul class="chips">
              @for (p of props(); track $index) {
                <li><button type="button" class="chip" (click)="removeProp($index)" [attr.aria-label]="t('events.removeProp')">{{ p.key }} {{ t('events.op.' + p.op) }} {{ p.value ?? '' }} &times;</button></li>
              }
            </ul>
          }
        </fieldset>
        <div class="row">
          <button st-button variant="primary" type="submit">{{ t('sessions.apply') }}</button>
          <button st-button variant="ghost" type="button" (click)="reset()">{{ t('sessions.reset') }}</button>
        </div>
      </form>

      @if (error()) { <st-load-error (retry)="retry()" /> }
      @if (!error() || rows().length) {
      <st-table [columns]="columns()" [rows]="rows()" [loading]="loading() && !rows().length" [clickable]="true" [caption]="t('nav.events')" [csvName]="'events'"
        [emptyTitle]="hasFilters() ? t('events.noMatch') : received() ? t('observe.filtered') : t('events.empty')" [emptyHelp]="'evenements-personnalises'"
        [emptyText]="hasFilters() ? '' : received() ? t('observe.filteredHint') : t('events.emptyText')" (rowClick)="selected.set($event.raw)">
        @if (!hasFilters() && received()) { <button empty-action st-button variant="primary" type="button" (click)="global.set(wide)">{{ t('observe.widen') }}</button> }
        @if (!hasFilters() && received() === false) { <a empty-action st-button variant="primary" routerLink="/settings/install" [queryParams]="global.params()">{{ t('overview.install') }}</a> }
        <ng-template #stCell let-row let-col="col">
          @switch (col.key) {
            @case ('time') { <span class="nw" [title]="row.timeExact">{{ row.time }}</span> }
            @case ('name') { <st-badge [tone]="row.raw.name === '$error' ? 'danger' : row.raw.name.startsWith('$') ? 'neutral' : 'primary'">{{ row.name }}</st-badge> }
            @case ('user') { <code class="cut" [title]="row.user">{{ row.user }}</code> }
            @case ('props') {
              <span class="props" [attr.title]="row.props.all || null">
                @for (p of row.props.shown; track p.k) { <span class="kv"><span class="k">{{ p.k }}</span> <span class="v">{{ p.v }}</span></span> }
                @if (row.props.rest) { <span class="more">+{{ row.props.rest }}</span> }
              </span>
            }
            @default { {{ row[col.key] }} }
          }
        </ng-template>
      </st-table>
      }
      @if (next()) { <div class="row"><button st-button type="button" (click)="load(false)" [loading]="loading()">{{ t('share.more') }}</button></div> }
    </div>}</st-project-gate>

    <st-sheet [open]="!!selected()" (openChange)="$event || selected.set(null)" [title]="selected()?.name ?? ''">
      @if (selected(); as e) {
        <p class="small muted">{{ i18n.date(e.ts) }} - <code>{{ e.distinctId }}</code></p>
        <pre class="json" tabindex="0">{{ json(e) }}</pre>
        <div class="row">
          @if (e.sessionId) {
            <a st-button variant="primary" routerLink="/sessions/{{ e.sessionId }}" [queryParams]="replayParams(e)">{{ t('events.openSession') }}</a>
          }
          <a st-button routerLink="/funnels" [queryParams]="withQ(funnelLink(e.name, pagePath(e)))">{{ t('events.toFunnel') }}</a>
          <a st-button routerLink="/trends" [queryParams]="withQ(trendLink(e.name))">{{ t('events.toTrend') }}</a>
        </div>
      }
    </st-sheet>
  `,
  styles: `
    .page { grid-template-columns: minmax(0, 1fr); }
    .form { display: grid; gap: var(--sp-5); }
    .form-toggle { display: none; }
    @media (max-width: 720px) { .form-toggle { display: inline-flex; justify-self: start; } .form.folded { display: none; } }
    .nw { white-space: nowrap; }
    legend { padding: 0; margin-bottom: var(--sp-3); font-size: var(--fs-13); font-weight: 560; }
    .fields { display: grid; gap: var(--sp-3) var(--sp-4); grid-template-columns: repeat(auto-fill, minmax(min(100%, 200px), 1fr)); align-items: end; }
    fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: var(--sp-3); min-width: 0; }
    .chips { display: flex; flex-wrap: wrap; gap: var(--sp-2); list-style: none; margin: 0; padding: 0; }
    .chip { min-height: var(--hit); padding: 0 var(--sp-3); border: 0; border-radius: 999px; background: var(--surface-2); cursor: pointer; font-size: var(--fs-13); }
    .cut { display: inline-block; max-width: 18ch; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; vertical-align: bottom; }
    .props { display: flex; align-items: baseline; max-width: 48ch; overflow: hidden; gap: var(--sp-4); font: var(--fs-13)/var(--lh-13) var(--font-mono); white-space: nowrap; }
    .kv { display: inline-flex; gap: var(--sp-2); min-width: 0; } .k { color: var(--text-2); } .v { max-width: 20ch; overflow: hidden; text-overflow: ellipsis; }
    .more { color: var(--text-2); }
    .json { margin: 0 0 var(--sp-4); padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); overflow: auto; max-height: 50dvh; white-space: pre-wrap; word-break: break-word; }
  `,
})
export class EventsPage {
  protected readonly ws = inject(Workspace);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ObserveApi);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  protected readonly global = inject(GlobalFilters);

  private readonly f = toSignal(this.route.queryParams.pipe(map(parseEventFilters)), { initialValue: parseEventFilters({}) });
  protected readonly hasFilters = computed(() => { const f = this.f(); return !!(f.name || f.user || f.session || f.props.length); });
  /** Filters applied (name, user, session, each property): the count on the phone's "Filters" chip. */
  protected readonly activeFilters = computed(() => { const f = this.f(); return (f.name ? 1 : 0) + (f.user ? 1 : 0) + (f.session ? 1 : 0) + f.props.length; });
  /** Phones only: the form starts folded (wider screens always show it, see the styles). */
  protected readonly formOpen = signal(false);
  /** Form model, mirrors the URL filters. */
  protected readonly name = signal(''); protected readonly user = signal(''); protected readonly session = signal(''); protected readonly props = signal<PropFilter[]>([]);
  protected readonly propKey = signal(''); protected readonly propOp = signal<string>('eq'); protected readonly propValue = signal('');
  protected readonly opOptions = computed(() => OPS.map((o) => ({ value: o, label: this.t('events.op.' + o) })));
  protected readonly names = signal<string[]>([]); protected readonly keys = signal<string[]>([]); protected readonly values = signal<string[]>([]);

  protected readonly rowsData = signal<EventRow[]>([]);
  protected readonly next = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal(false);
  protected readonly selected = signal<EventRow | null>(null);
  protected readonly received = everReceived(() => !this.loading() && !this.error() && !this.rowsData().length && !this.hasFilters());
  protected readonly wide = WIDE_FILTERS;
  private gen = 0;
  /** Time zone the days of the period are cut in. */
  private readonly tz = computed(() => this.ws.project()?.timezone);
  /** Window of the first page: the next pages ask for the same one (a fresh "now" per page would slide the window under the cursor). */
  private bounds: Bounds | null = null;
  /** What the last failed call was, so that "Retry" repeats that call and does not throw away the pages already loaded. */
  private failedReset = true;

  constructor() {
    const names = debounce(() => void this.fetchNames(), 200), values = debounce(() => void this.fetchValues(), 200);
    this.suggestNames = names; this.suggestValues = values;
    inject(DestroyRef).onDestroy(() => { names.cancel(); values.cancel(); });
    effect(() => {
      const f = this.f(); this.global.value(); this.tz();
      // Raw events are personal data: nothing is asked for while the role is unknown or its custom role took them away.
      if (!this.ws.can('view_personal_data')) return;
      untracked(() => { this.name.set(f.name ?? ''); this.user.set(f.user ?? ''); this.session.set(f.session ?? ''); this.props.set(f.props); void this.fetchNames(); void this.fetchKeys(); this.load(true); });
    });
  }

  protected suggestNames: () => void = () => undefined;
  protected suggestValues: () => void = () => undefined;
  private get project() { return this.global.value().project; }
  private async fetchNames(): Promise<void> { const p = this.project; if (p) try { this.names.set((await this.api.eventNames(p, this.name() || undefined)).map((n) => n.name)); } catch { /* suggestions are optional */ } }
  private async fetchKeys(): Promise<void> { const p = this.project; if (p) try { this.keys.set((await this.api.eventProps(p, this.name() || undefined)).map((k) => k.key)); } catch { /* optional */ } }
  private async fetchValues(): Promise<void> { const p = this.project, k = this.propKey(); if (p && k) try { this.values.set((await this.api.propValues(p, k, this.name() || undefined)).map((v) => v.value)); } catch { /* optional */ } }

  protected async load(reset: boolean): Promise<void> {
    const g = this.global.value(); if (!g.project) return;
    const gen = reset ? ++this.gen : this.gen;
    this.loading.set(true); this.error.set(false);
    if (reset) { this.rowsData.set([]); this.next.set(null); this.bounds = rangeBounds(g, new Date(), this.tz()); }
    try {
      const r = await this.api.events(g.project, toEventsQuery(this.f(), g, this.bounds ??= rangeBounds(g, new Date(), this.tz()), reset ? null : this.next()));
      if (gen !== this.gen) return; // a newer query superseded this one
      this.rowsData.update((rows) => [...rows, ...r.events]); this.next.set(r.nextCursor);
    } catch { if (gen === this.gen) { this.error.set(true); this.failedReset = reset; } } finally { if (gen === this.gen) this.loading.set(false); }
  }
  protected retry(): void { void this.load(this.failedReset); }

  protected readonly columns = computed<Column<{ raw: EventRow }>[]>(() => [
    // `value`: what the CSV export holds. Without it the time column gave the relative label ("Today, 10:09") and the properties "[object Object]".
    { key: 'time', label: this.t('events.col.time'), value: (r) => r.raw.ts }, { key: 'name', label: this.t('events.col.name') }, { key: 'user', label: this.t('sessions.col.user') },
    { key: 'props', label: this.t('events.col.props'), value: (r) => JSON.stringify(r.raw.props ?? {}) },
  ]);
  protected readonly rows = computed(() => this.rowsData().map((e) => ({ raw: e, time: this.i18n.recent(e.ts), timeExact: this.i18n.date(e.ts), name: e.name, user: e.distinctId, props: propEntries(e.props, 2) })));

  protected readonly canAddProp = computed(() => !!this.propKey().trim() && (!needsValue(this.propOp() as PropFilter['op']) || !!this.propValue()));
  protected addProp(): void {
    const key = this.propKey().trim(); if (!key || !this.canAddProp()) return;
    const p: PropFilter = { key, op: this.propOp() as PropFilter['op'], ...(needsValue(this.propOp() as PropFilter['op']) ? { value: this.propValue() } : {}) };
    this.props.update((a) => [...a, p]);
    this.propKey.set(''); this.propValue.set('');
  }
  protected removeProp(i: number): void { this.props.update((a) => removeAt(a, i)); }
  /** A property filter typed but not added yet counts too: "Apply" must not drop it. */
  protected apply(e: Event): void { e.preventDefault(); this.addProp(); void this.router.navigate([], { queryParams: serializeEventFilters({ name: this.name().trim() || null, user: this.user().trim() || null, session: this.session().trim() || null, props: this.props() }), queryParamsHandling: 'merge' }); }
  protected reset(): void { this.name.set(''); this.user.set(''); this.session.set(''); this.props.set([]); this.propKey.set(''); this.propValue.set(''); this.apply(new Event('submit')); }
  protected json = (e: EventRow) => JSON.stringify({ id: e.id, ts: e.ts, name: e.name, distinctId: e.distinctId, sessionId: e.sessionId, environment: e.environment, props: e.props }, null, 2);
  protected replayParams = (e: EventRow) => ({ ...this.global.params(), at: e.ts });
  protected readonly funnelLink = funnelLink;
  protected readonly trendLink = trendLink;
  protected withQ = (q: string) => ({ ...this.global.params(), q });
  /** Path of a page view, so its funnel targets that page whatever the host (prod, preview, localhost); the home page means no filter. */
  protected pagePath(e: EventRow): string {
    if (e.name !== '$pageview') return '';
    try { const p = new URL(String(e.props['url'])).pathname; return p === '/' ? '' : p; } catch { return ''; }
  }
}
