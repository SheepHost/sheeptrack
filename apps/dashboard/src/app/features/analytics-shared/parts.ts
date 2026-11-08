import { ChangeDetectionStrategy, Component, computed, effect, inject, input, model, output, signal } from '@angular/core';
import { AnalyticsApi, PROP_OPS, PropFilter, PropOp } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Router } from '@angular/router';
import { Workspace } from '../../core/workspace';
import { ObserveApi } from '../../core/api-observe';
import type { GuideSlug } from '../help/guide.model';
import { guideForUrl } from '../help/help.links';
import { Button, EmptyState, IconButton, Select, skeletonGate } from '../../ui';

/** Shared control styles (component styles are scoped, so features spread this string into their own `styles`). */
export const FORM_CSS = `
  .f { min-height: var(--hit); padding: 0 var(--sp-3); background: var(--surface); color: var(--text); border: 1px solid var(--border-strong); border-radius: var(--r-control); min-width: 0; width: 100%; }
  .f:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
  .row { display: flex; flex-wrap: wrap; gap: var(--sp-3) var(--sp-4); align-items: end; }
  .field { display: grid; gap: var(--sp-2); min-width: 0; } .field > span { font-size: var(--fs-13); font-weight: 560; }
  .chk { display: inline-flex; align-items: center; gap: var(--sp-2); min-height: var(--hit); cursor: pointer; }
  .chk input { width: 16px; height: 16px; accent-color: var(--primary); }
  .actions { display: flex; gap: var(--sp-2); flex-wrap: wrap; }
  .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: var(--sp-4); }
  h2 { font-size: var(--fs-17); line-height: var(--lh-17); letter-spacing: var(--track-17); margin: 0; }
`;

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

/**
 * Event-name field with project autocompletion (native datalist: keyboard and mobile friendly). `$pageview` reads as
 * "Page view". With `source="props"` it completes the property keys seen in the project instead (breakdowns).
 */
@Component({
  selector: 'st-event-input',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label class="field"><span [class.sr-only]="hideLabel()">{{ label() }}</span>
      <input class="f" [value]="shown(value())" [attr.list]="id" [placeholder]="placeholder()" (input)="value.set(raw($any($event.target).value))" autocomplete="off" spellcheck="false" />
    </label>
    <datalist [id]="id">@for (n of names(); track n) { <option [value]="shown(n)"></option> }</datalist>
  `,
  styles: [`:host { display: block; min-width: 0; flex: 1 1 180px; } ${FORM_CSS}`],
})
export class EventInput {
  readonly label = input.required<string>();
  readonly hideLabel = input(false);
  readonly placeholder = input('');
  readonly value = model('');
  readonly source = input<'events' | 'props'>('events');
  private static n = 0;
  protected readonly id = `st-ev-${EventInput.n++}`;
  private readonly api = inject(AnalyticsApi);
  private readonly observe = inject(ObserveApi);
  private readonly ws = inject(Workspace);
  private readonly t = inject(I18n).t;
  protected readonly names = signal<string[]>([]);
  protected readonly shown = (v: string) => (v === '$pageview' && this.source() === 'events' ? this.t('ana.pageview') : v);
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
  styles: [`:host { display: grid; gap: var(--sp-2); justify-items: start; } .line { display: flex; gap: var(--sp-2); flex-wrap: wrap; align-items: center; width: 100%; } .key { flex: 1 1 140px; width: auto; } .val { flex: 1 1 140px; width: auto; } .op { width: 120px; } ${FORM_CSS}`],
})
export class PropFilters {
  readonly value = model<PropFilter[]>([]);
  protected readonly t = inject(I18n).t;
  protected readonly ops = computed(() => PROP_OPS.map((o) => ({ value: o, label: this.t('ana.op.' + o) })));
  protected hasValue = (op: PropOp) => !NO_VALUE.includes(op);
  protected show = (v: unknown) => (Array.isArray(v) ? v.join(',') : v == null ? '' : String(v));
  protected parse(op: PropOp, raw: string): unknown {
    if (op === 'in') return raw.split(',').map((s) => s.trim()).filter(Boolean);
    return ['gt', 'gte', 'lt', 'lte'].includes(op) && raw.trim() !== '' && !isNaN(+raw) ? +raw : raw;
  }
  protected add() { this.value.update((v) => [...v, { key: '', op: 'eq', value: '' }]); }
  protected remove(i: number) { this.value.update((v) => v.filter((_, j) => j !== i)); }
  protected patch(i: number, p: Partial<PropFilter>) { this.value.update((v) => v.map((f, j) => (j === i ? { ...f, ...p } : f))); }
}
