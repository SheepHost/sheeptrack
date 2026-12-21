import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, Toasts, Toggle } from '../../ui';
import { LoadError } from '../observe/load-error';
import { formatMoney, refusalText } from './billing.logic';
import { creditState, ledgerDetail } from './credits.logic';
import { CreditsView, LedgerEntry, OrganizationApi } from './organization.api';

/**
 * Organization > Plan, under the plans: extra usage paid with credit points. The balance and what it allows, the owner's switch, the
 * rates, this month's extra usage, the packs on sale (Stripe Checkout, points added when Stripe confirms the payment) and the history.
 * Shown by the billing card under the plans, with the `credits` part of its GET …/billing (null without self-serve billing: hidden),
 * so a load error of the page is one error with one Retry. Only the history is read here.
 */
@Component({
  selector: 'st-organization-credits',
  imports: [Badge, Button, ConfirmSheet, LoadError, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (c(); as v) {
      <section class="card stack" aria-labelledby="credits-title" data-test="credits">
        <div class="row between">
          <h2 id="credits-title">{{ t('credits.title') }}</h2>
          <st-badge [tone]="state().tone" data-test="credits-state">{{ t('credits.state.' + state().key) }}</st-badge>
        </div>
        <p class="muted small">{{ t('credits.intro') }}</p>

        <div class="balance">
          <span class="muted small">{{ t('credits.balance') }}</span>
          <strong class="num big" [class.neg]="v.enabled && v.available && v.balance <= 0" data-test="credits-balance">{{ t('credits.points', { n: i18n.number(v.balance) }) }}</strong>
          @if (state().key === 'empty' && v.enabled) { <p class="err small" role="alert">{{ t('credits.emptyHint') }}</p> }
          @if (state().key === 'low') { <p class="warn small" role="status">{{ t('credits.lowHint') }}</p> }
        </div>

        @if (!v.available) {
          <p class="small" data-test="credits-unavailable">{{ t(v.balance > 0 ? 'credits.unavailableKept' : 'credits.unavailable') }}</p>
        }
        <div class="row between toggle-row">
          <div>
            <strong>{{ t('credits.toggle') }}</strong>
            <p class="muted small">{{ t(v.enabled ? 'credits.toggleOn' : 'credits.toggleOff') }}</p>
          </div>
          <st-toggle data-test="credits-toggle" [label]="t('credits.toggle')" [checked]="v.enabled" [busy]="busy() === 'toggle'"
                     [disabled]="!owner() || !!busy() || (!v.available && !v.enabled)" [intercept]="true" (requested)="setEnabled($event)" />
        </div>
        @if (!owner()) { <p class="muted small">{{ t('credits.ownerOnly') }}</p> }

        @if (v.rates; as r) {
          <h3>{{ t('credits.rates') }}</h3>
          <ul class="plain small" role="list" data-test="credits-rates">
            <li>{{ t('credits.rate.events', { n: i18n.number(r.events_per_1000) }) }}</li>
            <li>{{ t('credits.rate.sessions', { n: i18n.number(r.replay_session) }) }}</li>
            <li>{{ t('credits.rate.storage', { n: i18n.number(r.replay_100mb) }) }}</li>
          </ul>
          <p class="muted small" data-test="credits-month">{{ t('credits.month', { events: i18n.number(v.extra.events), sessions: i18n.number(v.extra.replay_sessions), mb: i18n.number(mb(v.extra.replay_bytes)), points: i18n.number(v.pointsThisPeriod) }) }}</p>
        }

        <h3>{{ t('credits.packs') }}</h3>
        @if (!v.packs.length) {
          <p class="muted small">{{ t('credits.noPacks') }}</p>
        } @else {
          <div class="packs">
            @for (p of v.packs; track p.id) {
              <article class="pack" [attr.data-test]="'pack-' + p.id">
                <strong class="num">{{ t('credits.points', { n: i18n.number(p.points) }) }}</strong>
                <span class="num price">{{ p.amount != null && v.currency ? money(v.currency, p.amount) : t('credits.noPrice', { currency: (v.currency ?? '').toUpperCase() }) }}</span>
                @if (owner()) {
                  <button st-button variant="primary" size="sm" type="button" [attr.data-test]="'buy-' + p.id" [loading]="busy() === p.id"
                          [disabled]="!!busy() || !v.available || p.amount == null" (click)="confirmBuy(p)">{{ t('credits.buy') }}</button>
                }
              </article>
            }
          </div>
          <p class="muted small">{{ t('credits.never') }}</p>
        }

        <h3>{{ t('credits.history') }}</h3>
        @if (ledgerFailed()) {
          <st-load-error [message]="t('credits.loadFailed')" (retry)="loadLedger(orgId())" />
        } @else if (!ledger().length) {
          <p class="muted small" data-test="credits-history-empty">{{ t('credits.historyEmpty') }}</p>
        } @else {
          <div class="scroll">
            <table class="ledger" data-test="credits-history">
              <caption class="sr-only">{{ t('credits.history') }}</caption>
              <thead><tr><th scope="col">{{ t('credits.col.date') }}</th><th scope="col">{{ t('credits.col.what') }}</th><th scope="col" class="r">{{ t('credits.col.points') }}</th><th scope="col" class="r">{{ t('credits.col.balance') }}</th></tr></thead>
              <tbody>
                @for (e of ledger(); track e.id) {
                  <tr>
                    <td class="num nowrap">{{ i18n.date(e.createdAt) }}</td>
                    <td><strong>{{ t('credits.kind.' + e.kind) }}</strong>@if (detail(e); as d) { <span class="muted small"> · {{ d }}</span> }</td>
                    <td class="num r" [class.pos]="e.points > 0">{{ (e.points > 0 ? '+' : '') + i18n.number(e.points) }}</td>
                    <td class="num r">{{ i18n.number(e.balanceAfter) }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
          @if (next()) { <button st-button variant="secondary" size="sm" type="button" [loading]="busy() === 'more'" [disabled]="!!busy()" (click)="more()">{{ t('credits.more') }}</button> }
        }
      </section>
      <st-confirm-sheet [open]="!!buying()" (openChange)="$event || buying.set(null)" [title]="t('credits.confirm.title')"
        [message]="buying() ? t('credits.confirm', { points: i18n.number(buying()!.points), price: money(v.currency ?? '', buying()!.amount ?? 0) }) : ''"
        [confirmLabel]="t('credits.confirm.ok')" (confirmed)="buy()" />
    }
  `,
  styles: `
    :host { display: block; margin-top: var(--sp-4); }
    h2 { margin: 0; } h3 { font-size: var(--fs-15); margin-top: var(--sp-2); } p { margin: 0; }
    .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .between { justify-content: space-between; }
    .toggle-row { align-items: start; flex-wrap: nowrap; } .toggle-row > div { min-width: 0; }
    .balance { display: grid; gap: var(--sp-1); }
    .big { font-size: 1.75rem; font-weight: 650; letter-spacing: -0.01em; } .big.neg { color: var(--danger-text); }
    .warn { color: var(--warning); } .err { color: var(--danger-text); }
    .plain { margin: 0; padding-left: 1.1rem; display: grid; gap: var(--sp-1); }
    .packs { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); }
    .pack { display: grid; gap: var(--sp-2); align-content: start; padding: var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-card); background: var(--surface); }
    .pack strong { font-size: 1.1rem; } .price { color: var(--text-2); }
    .scroll { overflow-x: auto; }
    .ledger { width: 100%; border-collapse: collapse; font-size: var(--fs-14); }
    .ledger th { text-align: left; font-weight: 600; color: var(--text-2); font-size: var(--fs-13); padding: var(--sp-2); border-bottom: 1px solid var(--border); }
    .ledger td { padding: var(--sp-2); border-bottom: 1px solid var(--border); vertical-align: top; }
    .r { text-align: right !important; } .nowrap { white-space: nowrap; } .pos { color: var(--primary-text); }
  `,
})
export class OrganizationCredits implements OnInit {
  readonly orgId = input.required<string>();
  readonly owner = input(false);
  /** The `credits` part of GET …/billing, read by the billing card. */
  readonly credits = input<CreditsView | null | undefined>(null);
  /** Something changed that the billing card should read again (back from Stripe). */
  readonly changed = output<void>();
  private readonly api = inject(OrganizationApi);
  private readonly toasts = inject(Toasts);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly c = signal<CreditsView | null>(null);
  protected readonly ledgerFailed = signal(false);
  protected readonly ledger = signal<LedgerEntry[]>([]);
  protected readonly next = signal<string | null>(null);
  protected readonly busy = signal<string | null>(null);
  protected readonly buying = signal<CreditsView['packs'][number] | null>(null);
  protected readonly state = computed(() => creditState(this.c()));
  private timer: ReturnType<typeof setTimeout> | undefined;
  private gone = false;

  constructor() {
    effect(() => { const v = this.credits() ?? null; untracked(() => this.c.set(v)); });
    effect(() => { const id = this.orgId(); untracked(() => void this.loadLedger(id)); });
    inject(DestroyRef).onDestroy(() => { this.gone = true; clearTimeout(this.timer); });
  }

  ngOnInit() {
    // Back from Stripe Checkout: the points come with the webhook, usually within seconds, sometimes later.
    const back = this.route.snapshot.queryParamMap.get('credits');
    if (back === 'success' || back === 'cancel') {
      this.toasts.show(this.t(back === 'success' ? 'credits.success' : 'credits.cancelled'), back === 'success' ? 'success' : 'info');
      if (back === 'success') this.awaitPoints(10);
      void this.router.navigate([], { queryParams: { credits: null }, queryParamsHandling: 'merge', replaceUrl: true });
    }
  }

  /** Reads the history every 3 s, for half a minute at most, until its last line no longer matches the balance on screen: the points are in. */
  private awaitPoints(tries: number): void {
    if (!tries || this.gone) return;
    this.timer = setTimeout(async () => {
      const id = this.orgId();
      const l = await firstValueFrom(this.api.creditLedger(id)).catch(() => null);
      if (id !== this.orgId() || !l?.items.length || l.items[0].balanceAfter === this.c()?.balance) { this.awaitPoints(tries - 1); return; }
      this.ledger.set(l.items); this.next.set(l.nextCursor); this.ledgerFailed.set(false);
      this.changed.emit();
    }, 3000);
  }

  protected async loadLedger(id: string) {
    this.ledgerFailed.set(false);
    try {
      const l = await firstValueFrom(this.api.creditLedger(id));
      if (id === this.orgId()) { this.ledger.set(l.items); this.next.set(l.nextCursor); }
    } catch {
      if (id === this.orgId()) this.ledgerFailed.set(true);
    }
  }

  protected mb(bytes: number) { return Math.round(bytes / 1024 ** 2); }
  protected money(currency: string, amount: number) { return formatMoney(this.i18n.lang(), currency, amount); }
  protected detail(e: LedgerEntry) { return ledgerDetail(e, this.t, this.i18n.number); }

  protected async setEnabled(on: boolean) {
    if (this.busy()) return;
    this.busy.set('toggle');
    try {
      const v = await firstValueFrom(this.api.setCredits(this.orgId(), on));
      this.c.set(v);
      this.toasts.show(this.t(on ? 'credits.enabled' : 'credits.disabled'), 'success');
    } catch (e) { this.toasts.show(this.failMessage(e), 'error'); }
    this.busy.set(null);
  }

  protected confirmBuy(p: CreditsView['packs'][number]) { if (!this.busy()) this.buying.set(p); }

  protected async buy() {
    const p = this.buying();
    this.buying.set(null);
    if (!p || this.busy()) return;
    this.busy.set(p.id);
    try {
      const { url } = await firstValueFrom(this.api.buyCredits(this.orgId(), p.id));
      this.go(url); // the button stays busy until the page unloads
    } catch (e) { this.toasts.show(this.failMessage(e), 'error'); this.busy.set(null); }
  }

  protected async more() {
    const cursor = this.next();
    if (!cursor || this.busy()) return;
    this.busy.set('more');
    try {
      const l = await firstValueFrom(this.api.creditLedger(this.orgId(), cursor));
      this.ledger.update((x) => [...x, ...l.items]); this.next.set(l.nextCursor);
    } catch { this.toasts.show(this.t('credits.loadFailed'), 'error'); }
    this.busy.set(null);
  }

  /** Sends the browser to Stripe (replaced in tests). */
  protected go(url: string) { window.location.assign(url); }

  private failMessage(e: unknown): string {
    if ((e as { error?: { error?: unknown } } | null)?.error?.error === 'paid_plan_required') return this.t('credits.unavailable');
    return refusalText(this.t, e) ?? this.t('credits.failed');
  }
}
