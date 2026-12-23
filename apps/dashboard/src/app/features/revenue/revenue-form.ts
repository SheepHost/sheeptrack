import { ChangeDetectionStrategy, Component, computed, effect, inject, output, signal, untracked } from '@angular/core';
import { firstValueFrom, map } from 'rxjs';
import { ProjectsApi } from '../../core/api';
import { AnalyticsApi, RevenueSuggestions } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Button, ConfirmSheet, Input, Select, Skeleton, Toasts } from '../../ui';
import { analysis, failureText } from '../analytics-shared/analysis';
import { EventInput } from '../analytics-shared/parts';
import { MoneyList } from './money';
import { currencyChoice, currencyInName, currencyOptions, sameSetting, toSetting } from './revenue.logic';

/**
 * The three questions of the revenue setting (which event is a purchase, where is the amount, in which currency), filled in from what the
 * project already receives, and what they give on the last 30 days before anything is saved. Used in the project settings and in the sheet of `st-revenue-invite`.
 */
@Component({
  selector: 'st-revenue-form',
  imports: [Button, ConfirmSheet, EventInput, Input, MoneyList, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="save($event)" novalidate>
      <div class="stack q">
        <st-event-input [label]="t('revenue.event')" placeholder="purchase" [value]="event()" (valueChange)="pickEvent($event)" />
        @if (events().length) {
          <div class="chips"><span class="muted small">{{ t('revenue.seen') }}</span>
            @for (e of events(); track e.name) { <button class="chip" type="button" [attr.aria-pressed]="event().trim() === e.name" (click)="pickEvent(e.name)">{{ e.name }} <span class="num muted">{{ i18n.number(e.count) }}</span></button> }
          </div>
        }
      </div>
      <div class="grid2">
        @if (amounts().length) {
          <st-select [label]="t('revenue.amount')" [options]="amounts()" [value]="amount()" (valueChange)="pickAmount($event)" />
        } @else {
          <st-input [label]="t('revenue.amount')" placeholder="amount" [value]="amount()" (valueChange)="pickAmount($event)" />
        }
        <st-select [label]="t('revenue.currency')" [options]="currencies()" [value]="currency()" (valueChange)="pickCurrency($event)" />
      </div>
      <p class="muted small">{{ t(noAmount() ? 'revenue.noAmount' : 'revenue.amountHint') }}</p>
      @if (sug.error(); as e) { <p class="muted small" role="status">{{ t('revenue.suggestFailed') }} {{ e }}</p> }

      <section class="preview stack" aria-live="polite" [attr.aria-busy]="preview.loading()" [attr.aria-label]="t('revenue.preview')">
        <h3>{{ t('revenue.preview') }}</h3>
        @if (!spec()) {
          <p class="muted small">{{ t('revenue.previewWait') }}</p>
        } @else if (preview.error(); as e) {
          <p class="err small" role="alert">{{ t('revenue.previewFailed') }} {{ e }} <button st-button size="sm" type="button" (click)="preview.reload()">{{ t('ana.retry') }}</button></p>
        } @else {
          <st-skeleton [loading]="!preview.data()" [lines]="2">
            @if (preview.data(); as p) {
              <div class="res" [class.stale]="preview.loading()">
                @if (p.events === 0) { <p>{{ t('revenue.previewNone', { e: spec()!.event }) }}</p> }
                @else if (p.purchases + p.refunds === 0) { <p class="err">{{ t('revenue.previewUnreadable', { n: i18n.number(p.events), a: spec()!.amountProperty }) }}</p> }
                @else {
                  <strong class="total"><st-money [amounts]="p.amounts" /></strong>
                  <p class="small num">{{ t('revenue.previewCounts', { p: i18n.number(p.purchases), b: i18n.number(p.buyers) }) }}</p>
                  @if (p.amounts.length > 1) { <p class="muted small">{{ t('revenue.apart') }}</p> }
                  @if (p.refunds) { <p class="muted small num">{{ t('revenue.previewRefunds', { n: i18n.number(p.refunds) }) }}</p> }
                  @if (p.ignored) { <p class="muted small num">{{ t('revenue.previewIgnored', { n: i18n.number(p.ignored) }) }}</p> }
                }
              </div>
            }
          </st-skeleton>
        }
      </section>
      @if (saveError()) { <p class="err small" role="alert">{{ saveError() }}</p> }
      <div class="row bar">
        @if (saved()) { <button st-button variant="ghost" type="button" [disabled]="busy()" (click)="clearing.set(true)">{{ t('revenue.off') }}</button> }
        <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!canSave()">{{ t('settings.save') }}</button>
      </div>
    </form>
    <st-confirm-sheet [(open)]="clearing" [title]="t('revenue.offTitle')" [message]="t('revenue.offMsg')" [confirmLabel]="t('revenue.off')" (confirmed)="turnOff()" />
  `,
  styles: `
    :host { display: block; }
    .q { gap: var(--sp-2); }
    .grid2 { display: grid; gap: var(--sp-4); grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); align-items: start; }
    .preview { padding: var(--sp-4); border-radius: var(--r-control); background: var(--surface-2); gap: var(--sp-2); }
    .preview h3 { font-size: var(--fs-13); line-height: var(--lh-13); letter-spacing: var(--track-13); font-weight: 600; color: var(--text-2); }
    .res { display: grid; gap: var(--sp-1); } .res.stale { opacity: .6; }
    .total { font-size: var(--fs-22); line-height: var(--lh-22); letter-spacing: var(--track-22); font-weight: 650; }
    .err { color: var(--danger-text); } .bar { justify-content: flex-end; }
    .chip .muted { font-weight: 500; } .chip[aria-pressed='true'] .muted { color: inherit; }
  `,
})
export class RevenueForm {
  /** Saved or turned off: the caller may close what holds the form. */
  readonly done = output<void>();
  private readonly ws = inject(Workspace);
  private readonly projects = inject(ProjectsApi);
  private readonly api = inject(AnalyticsApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;

  protected readonly event = signal('');
  protected readonly amount = signal('');
  protected readonly currency = signal('');
  /** What the person chose stays; the rest follows the suggestions. */
  private readonly picked = signal({ event: false, amount: false, currency: false });
  protected readonly busy = signal(false);
  protected readonly clearing = signal(false);
  protected readonly saveError = signal('');
  private readonly projectId = computed(() => this.ws.project()?.id);
  protected readonly saved = computed(() => this.ws.project()?.revenue ?? null);

  protected readonly sug = analysis(
    () => { const p = this.projectId(); return p ? { p, event: this.event().trim() } : null; },
    (r) => this.api.revenueSuggestions(r.p, r.event || undefined).pipe(map((s): RevenueSuggestions & { of: string } => ({ events: s?.events ?? [], amounts: s?.amounts ?? [], currencies: s?.currencies ?? [], of: r.event }))),
  );
  protected readonly events = computed(() => (this.sug.data()?.events ?? []).slice(0, 5));
  /** Properties of the event as it is typed now (not of the one before). */
  private readonly props = computed(() => { const s = this.sug.data(), e = this.event().trim(); return s && e && s.of === e ? s : null; });
  protected readonly amounts = computed(() => {
    const list = (this.props()?.amounts ?? []).map((a) => a.key), v = this.amount();
    if (!list.length) return [];
    return [...(v ? [] : [{ value: '', label: this.t('revenue.choose') }]), ...[...new Set([...(v ? [v] : []), ...list])].map((k) => ({ value: k, label: k }))];
  });
  /** The event is received, but nothing in it is a number. */
  protected readonly noAmount = computed(() => { const s = this.props(), p = this.preview.data(); return !!s && !s.amounts.length && !!p && p.events > 0; });
  protected readonly currencies = computed(() => {
    const v = this.currency(), found = this.props()?.currencies ?? [], saved = v.startsWith('p:') ? v.slice(2) : '';
    const props = [...found.map((c) => ({ value: `p:${c.key}`, label: this.t('revenue.currencyIn', { p: c.key, codes: c.codes.slice(0, 4).join(', ') + (c.codes.length > 4 ? '…' : '') }) }))];
    if (saved && !found.some((c) => c.key === saved)) props.push({ value: v, label: this.t('revenue.currencyProp', { p: saved }) });
    return [...(v ? [] : [{ value: '', label: this.t('revenue.choose') }]), ...props, ...currencyOptions(this.i18n.lang()).map((o) => ({ value: `c:${o.value}`, label: o.label }))];
  });
  protected readonly spec = computed(() => toSetting(this.event(), this.amount(), this.currency()));
  protected readonly preview = analysis(() => { const p = this.projectId(), spec = this.spec(); return p && spec ? { p, spec } : null; }, (r): ReturnType<AnalyticsApi['revenuePreview']> => this.api.revenuePreview(r.p, r.spec), 400);
  /** The total is on screen (or could not be computed) before the setting can be saved. */
  protected readonly canSave = computed(() => !!this.spec() && !this.busy() && !this.preview.loading() && (!!this.preview.data() || !!this.preview.error()) && !sameSetting(this.spec(), this.saved()));

  constructor() {
    // Keyed on the project: the refresh that follows a save must not wipe what is being typed.
    effect(() => {
      this.projectId();
      untracked(() => this.fill());
    });
    effect(() => {
      const s = this.sug.data(), props = this.props();
      untracked(() => {
        if (s && !this.picked().event && !this.event() && s.events[0]) { this.event.set(s.events[0].name); return; }
        if (!props) return;
        // One number in the event, or one named like an amount: that is it. Several anonymous numbers: the person chooses.
        if (!this.picked().amount && !this.amount()) { const a = props.amounts.find((x) => x.likely) ?? (props.amounts.length === 1 ? props.amounts[0] : undefined); if (a) this.amount.set(a.key); }
        this.guessCurrency();
      });
    });
  }

  /** The saved setting, or empty fields that the suggestions fill in. */
  private fill(): void {
    const r = this.saved();
    this.event.set(r?.event ?? ''); this.amount.set(r?.amountProperty ?? ''); this.currency.set(r ? currencyChoice(r) : '');
    this.picked.set({ event: !!r, amount: !!r, currency: !!r }); this.saveError.set('');
  }

  private guessCurrency(): void {
    if (this.picked().currency) return;
    const p = this.props()?.currencies[0], named = currencyInName(this.amount());
    this.currency.set(p ? `p:${p.key}` : named ? `c:${named}` : '');
  }

  protected pickEvent(v: string): void {
    if (v === this.event()) return;
    this.event.set(v); this.amount.set(''); this.currency.set('');
    this.picked.set({ event: true, amount: false, currency: false });
  }
  protected pickAmount(v: string): void { this.amount.set(v); this.picked.update((p) => ({ ...p, amount: true })); this.guessCurrency(); }
  protected pickCurrency(v: string): void { this.currency.set(v); this.picked.update((p) => ({ ...p, currency: true })); }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const spec = this.spec();
    if (spec && this.canSave()) await this.write(spec, 'revenue.saved');
  }
  protected async turnOff(): Promise<void> { if (!this.busy() && (await this.write(null, 'revenue.offDone'))) this.fill(); }

  private async write(revenue: ReturnType<typeof toSetting>, message: string): Promise<boolean> {
    const p = this.projectId();
    if (!p) return false;
    this.busy.set(true); this.saveError.set('');
    try {
      await firstValueFrom(this.projects.update(p, { revenue }));
      this.toasts.show(this.t(message), 'success');
      this.done.emit();
      await this.ws.refresh({ silent: true }).catch(() => undefined);
      return true;
    } catch (e) { this.saveError.set(`${this.t('settings.saveFailed')} ${failureText(this.t, e)}`); return false; } finally { this.busy.set(false); }
  }
}
