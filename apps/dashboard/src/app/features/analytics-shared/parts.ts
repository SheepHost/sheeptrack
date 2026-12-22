import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { AnalyticsApi, PROP_OPS, PropFilter, PropOp } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Router } from '@angular/router';
import { Workspace } from '../../core/workspace';
import { ObserveApi } from '../../core/api-observe';
import type { GuideSlug } from '../help/guide.model';
import { guideForUrl } from '../help/help.links';
import { Button, EmptyState, IconButton, Select, skeletonGate } from '../../ui';
import { Autocomplete } from '../observe/autocomplete';
import { patchAt, removeAt } from '../../core/list';

/**
 * Wraps an analysis result: thin progress bar while computing, skeleton on the very first load, an error with Retry
 * (previous data stays hidden behind it), or an empty state. The projected content shows when there is data.
 */
@Component({
  selector: 'st-analysis-state',
  imports: [Button, EmptyState],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[attr.aria-busy]': 'loading()' },
  template: `
    <div class="progress" [class.on]="loading()" role="progressbar" [attr.aria-label]="t('chart.loading')"><span></span></div>
    @if (error()) {
      <div class="err" role="alert"><p>{{ t('ana.error') }} <span class="muted small">{{ error() }}</span></p><button st-button (click)="retry.emit()">{{ t('ana.retry') }}</button></div>
    } @else if (!hasData()) {
      @if (sk()) { <div class="sk" aria-hidden="true"><span></span><span></span><span></span></div> }
    } @else if (empty()) {
      <st-empty-state [title]="emptyTitle() || t('ana.empty')" [description]="emptyText() || t('ana.emptyText')" [help]="help()"><ng-content select="[empty-action]" /></st-empty-state>
    } @else {
      <div class="body" [class.stale]="loading()"><ng-content /></div>
    }
  `,
  styles: `
    :host { position: relative; display: block; min-width: 0; }
    .progress { position: absolute; inset: 0 0 auto 0; height: 2px; overflow: hidden; opacity: 0; transition: opacity var(--dur-fast) linear; z-index: 1; }
    .progress.on { opacity: 1; }
    .progress span { display: block; height: 100%; background: linear-gradient(90deg, transparent, var(--primary), transparent); transform: translateX(-100%); animation: var(--shimmer); }
    .err { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4); flex-wrap: wrap; padding: var(--sp-4); border: 1px solid var(--danger); border-radius: var(--r-control); }
    .err p { margin: 0; }
    .sk { display: grid; gap: var(--sp-3); } .sk span { height: 56px; border-radius: 8px; background: var(--surface-2); opacity: var(--sk-opacity); animation: st-fade-in var(--dur-fast) var(--ease); }
    .body.stale { opacity: .85; transition: opacity var(--dur-fast) linear; }
    /* Blocks projected one after the other (KPI tiles then a chart card, two cards...) keep the page's rhythm instead of touching.
       A margin, not a grid: a grid would stretch a trailing button (cohort members' "Load more") to the full width.
       ::ng-deep because projected children do not carry this component's scope attribute. */
    .body > ::ng-deep * + :is(section, .card, .stats, .tiles, .grid-2, .grid-cards, st-table, st-funnel-bars) { margin-top: var(--sp-5); }
  `,
})
export class AnalysisState {
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly hasData = input(false);
  readonly empty = input(false);
  readonly emptyTitle = input('');
  readonly emptyText = input('');
  readonly emptyHelp = input<GuideSlug | ''>('');
  /** Explicit guide, else the guide of the current view. */
  protected readonly help = computed(() => this.emptyHelp() || (guideForUrl(this.router.url) ?? ''));
  private readonly router = inject(Router);
  readonly retry = output<void>();
  protected readonly t = inject(I18n).t;
  protected readonly sk = skeletonGate(() => this.loading() && !this.hasData());
}

/** An event under the name the editor gives it ("$pageview" reads as "Page view"); any other keeps the project's own name. */
export const eventLabel = (t: (key: string) => string, name: string): string => (name === '$pageview' ? t('ana.pageview') : name);
/** The value of a breakdown group; the server writes "(none)" for the events that do not carry the property. */
export const groupLabel = (t: (key: string) => string, value: string | undefined): string => (value === '(none)' ? t('insights.none') : value ?? '-');

/**
 * Event-name field with project autocompletion (native datalist: keyboard and mobile friendly). `$pageview` reads as
 * "Page view". With `source="props"` it completes the property keys seen in the project instead (breakdowns).
 */
@Component({
  selector: 'st-event-input',
  imports: [Autocomplete],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<st-autocomplete [label]="label()" [hideLabel]="hideLabel()" [placeholder]="placeholder()" [options]="options()" [value]="shown(value())" (valueChange)="value.set(raw($event))" />`,
  styles: [`:host { display: block; min-width: 0; flex: 1 1 180px; }`],
})
export class EventInput {
  readonly label = input.required<string>();
  readonly hideLabel = input(false);
  readonly placeholder = input('');
  readonly value = model('');
  readonly source = input<'events' | 'props'>('events');
  private readonly api = inject(AnalyticsApi);
  private readonly observe = inject(ObserveApi);
  private readonly ws = inject(Workspace);
  private readonly t = inject(I18n).t;
  private readonly names = signal<string[]>([]);
  protected readonly shown = (v: string) => (this.source() === 'events' ? eventLabel(this.t, v) : v);
  protected readonly options = computed(() => this.names().map(this.shown));
  protected readonly raw = (v: string) => (v === this.t('ana.pageview') && this.source() === 'events' ? '$pageview' : v);
  constructor() {
    effect(() => {
      const p = this.ws.project()?.id;
      if (!p) return;
      if (this.source() === 'props') void this.observe.eventProps(p).then((k) => this.names.set(k.map((x) => x.key)), () => undefined);
      else void this.api.eventNames(p).then((n) => this.names.set(n));
    });
  }
}

const NO_VALUE: PropOp[] = ['set', 'not_set'];

/** Editor for a list of property filters (key / operator / value). Values stay strings except numbers for comparisons and arrays for `in`. */
@Component({
  selector: 'st-prop-filters',
  imports: [Button, IconButton, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (f of value(); track $index; let i = $index) {
      <div class="line">
        <input class="f key" [value]="f.key" [attr.aria-label]="t('ana.propKey')" [placeholder]="t('ana.propKey')" (input)="patch(i, { key: $any($event.target).value })" />
        <st-select class="op" [options]="ops()" [value]="f.op" [label]="t('ana.propOp')" [hideLabel]="true" (valueChange)="patch(i, { op: $any($event) })" />
        @if (hasValue(f.op)) { <input class="f val" [value]="show(f.value)" [attr.aria-label]="t('ana.propValue')" [placeholder]="t('ana.propValue')" (input)="patch(i, { value: parse(f.op, $any($event.target).value) })" /> }
        <st-icon-button icon="remove" [label]="t('ana.remove')" (pressed)="remove(i)" />
      </div>
    }
    <button st-button variant="ghost" size="sm" type="button" (click)="add()">{{ t('ana.addFilter') }}</button>
  `,
  styles: [`:host { display: grid; gap: var(--sp-2); justify-items: start; } .line { display: flex; gap: var(--sp-2); flex-wrap: wrap; align-items: center; width: 100%; } .key { flex: 1 1 140px; width: auto; } .val { flex: 1 1 140px; width: auto; } .op { width: 120px; }`],
})
export class PropFilters {
  readonly value = model<PropFilter[]>([]);
  protected readonly t = inject(I18n).t;
  protected readonly ops = computed(() => PROP_OPS.map((o) => ({ value: o, label: this.t('ana.op.' + o) })));
  protected hasValue = (op: PropOp) => !NO_VALUE.includes(op);
  protected show = (v: unknown) => (Array.isArray(v) ? v.join(',') : v == null ? '' : String(v));
  protected parse(op: PropOp, raw: string): unknown {
    if (op === 'in') return raw.split(',').map((s) => s.trim()).filter(Boolean);
    return ['gt', 'gte', 'lt', 'lte'].includes(op) && raw.trim() !== '' && !Number.isNaN(+raw) ? +raw : raw;
  }
  protected add() { this.value.update((v) => [...v, { key: '', op: 'eq', value: '' }]); }
  protected remove(i: number) { this.value.update((v) => removeAt(v, i)); }
  protected patch(i: number, p: Partial<PropFilter>) { this.value.update((v) => patchAt(v, i, p)); }
}
