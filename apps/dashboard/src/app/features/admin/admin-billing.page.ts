import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, Input, Skeleton, Toasts, Toggle } from '../../ui';
import { LoadError } from '../observe/load-error';
import { formatMoney } from '../organization/billing.logic';
import { AdminApi, AdminBilling, AdminBillingSettings, AdminBillingStatus, AdminLimits, AdminPrice, AdminProduct } from './admin.api';
import { parseLimit, parsePriceId, validDate } from './admin.logic';
import { errorText } from './admin-common';
import { AdminCreditsSettings } from './admin-credits-settings';

const QUOTAS = ['events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month'] as const;
type PlanQuota = 'free' | 'starter' | 'premium' | 'enterprise';
type Q = Record<(typeof QUOTAS)[number], string>;
const toText = (l: AdminLimits | undefined): Q => Object.fromEntries(QUOTAS.map((k) => [k, typeof l?.[k] === 'number' ? String(l[k]) : ''])) as Q;

const ADDED_UNREAD = 'admin.billing.priceAddedUnread', ADDED_UNSELLABLE = 'admin.billing.priceAddedUnsellable';
/** A price is registered even when it cannot be sold: say so, with the reason, instead of a plain "added". */
export const addedKey = (p: Pick<AdminPrice, 'active' | 'currency'>): string => (p.active ? 'admin.billing.priceAdded' : p.currency ? ADDED_UNSELLABLE : ADDED_UNREAD);

/** Stripe as the server sees it, the catalog of prices, and the allowances. Keys are never shown, only whether they are there. */
@Component({
  selector: 'st-admin-billing',
  imports: [AdminCreditsSettings, Badge, Button, ConfirmSheet, Input, LoadError, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) {
      <st-load-error [message]="error()" (retry)="load()" />
    } @else if (!status() || !catalog()) {
      <st-skeleton [loading]="true" [lines]="8" />
    } @else {
      @let s = status()!;
      <section class="card stack" aria-labelledby="b-stripe">
        <h2 id="b-stripe">{{ t('admin.billing.stripe') }}</h2>
        @if (!s.multiTenant) { <p class="muted" data-test="single-tenant">{{ t('admin.billing.single') }}</p> }
        <dl class="kv">
          <dt>{{ t('admin.billing.secretKey') }}</dt><dd><st-badge [tone]="s.secretKey ? 'success' : 'danger'" data-test="secret-key">{{ t(s.secretKey ? 'admin.present' : 'admin.missing') }}</st-badge></dd>
          <dt>{{ t('admin.billing.webhookSecret') }}</dt><dd><st-badge [tone]="s.webhookSecret ? 'success' : 'danger'" data-test="webhook-secret">{{ t(s.webhookSecret ? 'admin.present' : 'admin.missing') }}</st-badge></dd>
          <dt>{{ t('admin.billing.mode') }}</dt>
          <dd>@if (s.mode) { <st-badge [tone]="s.mode === 'live' ? 'primary' : 'warning'" data-test="mode">{{ t('admin.mode.' + s.mode) }}</st-badge> } @else { <span class="muted">-</span> }</dd>
          <dt>{{ t('admin.billing.hosted') }}</dt><dd><st-badge [tone]="s.hosted ? 'success' : 'neutral'" data-test="hosted">{{ t(s.hosted ? 'admin.on' : 'admin.off') }}</st-badge></dd>
          <dt>{{ t('admin.billing.prices') }}</dt><dd class="num" data-test="prices-count">{{ t('admin.billing.pricesCount', { active: s.prices.active, total: s.prices.total }) }}</dd>
          @if (s.prices.unread) { <dt>{{ t('admin.billing.unread') }}</dt><dd class="num warn" data-test="prices-unread">{{ s.prices.unread }}</dd> }
          @if (validDate(s.prices.lastRefresh)) { <dt>{{ t('admin.billing.lastRead') }}</dt><dd class="num">{{ i18n.date(s.prices.lastRefresh!) }}</dd> }
          @if (s.apiBase) { <dt>{{ t('admin.billing.apiBase') }}</dt><dd class="mono small">{{ s.apiBase }}</dd> }
        </dl>
        @if (s.multiTenant && !s.secretKey) { <p class="warn small" role="status">{{ t('admin.billing.noKey') }}</p> }
        @if (s.secretKey && s.mode === 'test') { <p class="warn small" role="status">{{ t('admin.billing.testMode') }}</p> }
        <p class="muted small">{{ t('admin.billing.webhookHint') }} <code class="mono">{{ webhookUrl }}</code></p>
      </section>

      <section class="card stack" aria-labelledby="b-products">
        <h2 id="b-products">{{ t('admin.billing.catalog') }}</h2>
        <p class="muted small">{{ t('admin.billing.catalogHint') }}</p>
        @for (p of products(); track p.key) {
          <div class="product" [attr.data-test]="'product-' + p.key">
            <div class="between">
              <div><strong>{{ p.name }}</strong>&ngsp;<span class="mono small muted">{{ p.key }}</span><p class="muted small">{{ p.description }}</p></div>
              @if (p.kind === 'plan' || p.active) { <st-toggle [label]="t('admin.billing.sold', { name: p.name })" [checked]="p.active" [disabled]="!!busy()" (checkedChange)="setActive(p, $event)" /> }
            </div>
            @if (p.prices.length) {
              <ul class="prices" role="list">
                @for (pr of p.prices; track pr.stripePriceId) {
                  <li>
                    <span class="mono small">{{ pr.stripePriceId }}</span>
                    <span class="num">{{ priceLabel(pr) }}</span>
                    @if (pr.removedAt) {
                      <st-badge tone="neutral" [attr.title]="t('admin.billing.removedHint')">{{ t('admin.billing.removed') }}</st-badge>
                    } @else {
                      <st-badge [tone]="pr.active ? 'success' : 'neutral'">{{ t(pr.active ? 'admin.billing.sellable' : 'admin.billing.notSold') }}</st-badge>
                      <button st-button size="sm" variant="danger" type="button" [disabled]="!!busy()" (click)="removing.set(pr)">{{ t('admin.billing.removePrice') }}</button>
                    }
                  </li>
                }
              </ul>
            } @else { <p class="muted small">{{ t('admin.billing.noPrice') }}</p> }
            @if (p.kind === 'plan') {
              <form class="add" (submit)="addPrice($event, p)" novalidate>
                <st-input [label]="t('admin.billing.addPrice')" placeholder="price_…" [value]="draft()[p.key] ?? ''" (valueChange)="setDraft(p.key, $event)" [error]="draftError()[p.key] ?? ''" />
                <button st-button type="submit" [loading]="busy() === 'add:' + p.key" [disabled]="!!busy()">{{ t('admin.billing.add') }}</button>
              </form>
            }
          </div>
        }
      </section>

      <section class="card stack" aria-labelledby="b-tax">
        <h2 id="b-tax">{{ t('admin.billing.tax') }}</h2>
        <div class="between">
          <p class="muted small">{{ t('admin.billing.taxHint') }}</p>
          <st-toggle data-test="tax-toggle" [label]="t('admin.billing.taxLabel')" [checked]="!!catalog()!.settings?.taxEnabled" [disabled]="!!busy()" [busy]="busy() === 'tax'" [intercept]="true" (requested)="$event ? askTaxOn() : saveTax(false)" />
        </div>
        @if (catalog()!.settings?.taxEnabled) { <p class="small" data-test="tax-on">{{ t('admin.billing.taxOn') }}</p> }
        @else { <p class="muted small" data-test="tax-off">{{ t('admin.billing.taxOff') }}</p> }
      </section>

      <st-admin-credits-settings [settings]="catalog()!.settings" [busy]="busy() === 'credits'" (saved)="saveCredits($event)" />

      <section class="card stack" aria-labelledby="b-settings">
        <h2 id="b-settings">{{ t('admin.billing.settings') }}</h2>
        <form class="stack" (submit)="saveSettings($event)" novalidate>
          <st-input [label]="t('admin.billing.defaultCurrency')" [(value)]="currency" [error]="settingsErrors()['currency'] ?? ''" />
          <fieldset class="stack"><legend>{{ t('admin.billing.free') }}</legend>
            <p class="muted small">{{ t('admin.billing.allowanceHint') }}</p>
            <div class="three">@for (k of quotas; track k) { <st-input [label]="t('admin.limit.' + k)" inputmode="numeric" [value]="free()[k]" (valueChange)="setQuota('free', k, $event)" [error]="settingsErrors()['free.' + k] ?? ''" /> }</div>
          </fieldset>
          <fieldset class="stack"><legend>{{ t('admin.billing.starter') }}</legend>
            <div class="three">@for (k of quotas; track k) { <st-input [label]="t('admin.limit.' + k)" inputmode="numeric" [value]="starter()[k]" (valueChange)="setQuota('starter', k, $event)" [error]="settingsErrors()['starter.' + k] ?? ''" /> }</div>
          </fieldset>
          <fieldset class="stack"><legend>{{ t('admin.billing.premium') }}</legend>
            <div class="three">@for (k of quotas; track k) { <st-input [label]="t('admin.limit.' + k)" inputmode="numeric" [value]="premium()[k]" (valueChange)="setQuota('premium', k, $event)" [error]="settingsErrors()['premium.' + k] ?? ''" /> }</div>
          </fieldset>
          <fieldset class="stack"><legend>{{ t('admin.billing.enterprise') }}</legend>
            <div class="three">@for (k of quotas; track k) { <st-input [label]="t('admin.limit.' + k)" inputmode="numeric" [value]="enterprise()[k]" (valueChange)="setQuota('enterprise', k, $event)" [error]="settingsErrors()['enterprise.' + k] ?? ''" /> }</div>
          </fieldset>
          <div class="row"><button st-button variant="primary" type="submit" [loading]="busy() === 'settings'" [disabled]="!!busy()">{{ t('admin.save') }}</button></div>
        </form>
      </section>

      <st-confirm-sheet [open]="taxConfirm()" (openChange)="$event || taxConfirm.set(false)" [title]="t('admin.billing.taxConfirmTitle')"
        [message]="t('admin.billing.taxConfirm')" [confirmLabel]="t('admin.billing.taxConfirmOk')" (confirmed)="saveTax(true)" />
      <st-confirm-sheet [open]="!!removing()" (openChange)="$event || removing.set(null)" [title]="t('admin.billing.removePrice')"
        [message]="t('admin.billing.removeConfirm', { id: removing()?.stripePriceId ?? '' })" [danger]="true" [confirmLabel]="t('admin.billing.removePrice')" (confirmed)="removePrice()" />
    }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    .kv { display: grid; grid-template-columns: 1fr auto; gap: var(--sp-2) var(--sp-5); margin: 0; } .kv dd { margin: 0; text-align: right; } .kv dt { color: var(--text-2); }
    .mono { font-family: var(--font-mono); overflow-wrap: anywhere; } .warn { color: var(--warning); } p { margin: 0; } code { background: var(--surface-2); padding: 0 var(--sp-1); border-radius: 4px; }
    .product { display: grid; gap: var(--sp-3); padding-top: var(--sp-4); border-top: 1px solid var(--border); } .between { display: flex; justify-content: space-between; gap: var(--sp-3); align-items: start; }
    .prices { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); } .prices li { display: flex; flex-wrap: wrap; gap: var(--sp-3); align-items: center; }
    .prices li .mono { flex: 1 1 14rem; } .add { display: flex; gap: var(--sp-3); align-items: end; flex-wrap: wrap; } .add st-input { flex: 1 1 16rem; }
    fieldset { border: 0; padding: 0; margin: 0; min-width: 0; } legend { font-weight: 600; padding: 0; margin-bottom: var(--sp-2); }
    .three { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--sp-3); }
  `,
})
export class AdminBillingPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  protected readonly quotas = QUOTAS;
  protected readonly validDate = validDate;
  protected readonly webhookUrl = `${location.origin}/api/v1/billing/webhook`;

  protected readonly status = signal<AdminBillingStatus | null>(null);
  protected readonly catalog = signal<AdminBilling | null>(null);
  /** The plans, plus the older per-module products only while they still have prices to manage: nothing can be sold under those any more. */
  protected readonly products = computed(() => (this.catalog()?.products ?? []).filter((p) => p.kind === 'plan' || p.prices.length > 0));
  protected readonly error = signal('');
  protected readonly busy = signal<string | null>(null);
  protected readonly removing = signal<AdminPrice | null>(null);
  protected readonly draft = signal<Record<string, string>>({});
  protected readonly draftError = signal<Record<string, string>>({});
  protected readonly currency = signal('');
  protected readonly free = signal<Q>(toText(undefined));
  protected readonly starter = signal<Q>(toText(undefined));
  protected readonly premium = signal<Q>(toText(undefined));
  protected readonly enterprise = signal<Q>(toText(undefined));
  protected readonly settingsErrors = signal<Record<string, string>>({});

  constructor() { void this.load(); }

  protected priceLabel(p: AdminPrice) { return p.unitAmount == null || !p.currency ? this.t('admin.billing.unreadPrice') : formatMoney(this.i18n.lang(), p.currency, p.unitAmount); }
  protected setDraft(key: string, v: string) { this.draft.update((d) => ({ ...d, [key]: v })); }
  protected setQuota(which: PlanQuota, k: keyof Q, v: string) { this[which].update((q) => ({ ...q, [k]: v })); }

  protected async load() {
    this.error.set('');
    try {
      const [s, c] = await Promise.all([firstValueFrom(this.api.billingStatus()), firstValueFrom(this.api.billing())]);
      this.status.set(s); this.catalog.set(c);
      this.currency.set((c.settings?.defaultCurrency ?? s.defaultCurrency).toUpperCase());
      this.free.set(toText(c.settings?.freeLimits)); this.starter.set(toText(c.settings?.starterLimits)); this.premium.set(toText(c.settings?.premiumLimits)); this.enterprise.set(toText(c.settings?.enterpriseLimits));
    } catch (e) { const m = errorText(this.t, e, 'admin.err.load'); if (this.catalog()) this.toasts.show(m, 'error'); else this.error.set(m); }
  }

  /** Runs a write one at a time and reads everything again after it (also after a failure: it may have gone through). `ok`: the message key, or how to pick it from the answer. */
  private async act<R>(name: string, fn: () => Promise<R>, ok: string | ((r: R) => string), failKey: string): Promise<boolean> {
    if (this.busy()) return false;
    this.busy.set(name);
    let done = false;
    try {
      const r = await fn();
      const key = typeof ok === 'string' ? ok : ok(r);
      this.toasts.show(this.t(key), key === ADDED_UNREAD || key === ADDED_UNSELLABLE ? 'info' : 'success'); done = true;
    }
    catch (e) { this.toasts.show(errorText(this.t, e, failKey), 'error'); }
    finally { this.busy.set(null); }
    await this.load();
    return done;
  }

  protected setActive(p: AdminProduct, active: boolean) { void this.act(`product:${p.key}`, () => firstValueFrom(this.api.updateProduct(p.key, { active })), 'admin.billing.productSaved', 'admin.err.save'); }

  protected async addPrice(ev: Event, p: AdminProduct) {
    ev.preventDefault();
    const id = parsePriceId(this.draft()[p.key] ?? '');
    if (!id) { this.draftError.update((e) => ({ ...e, [p.key]: this.t(id === null ? 'admin.billing.priceRequired' : 'admin.plans.stripeInvalid') })); return; }
    this.draftError.update(({ [p.key]: _x, ...rest }) => rest);
    if (await this.act(`add:${p.key}`, () => firstValueFrom(this.api.addPrice(p.key, id)), addedKey, 'admin.err.save')) this.setDraft(p.key, '');
  }

  /** Off is immediate; on asks first, because every new payment page then adds tax and asks for the billing address. */
  protected readonly taxConfirm = signal(false);
  protected askTaxOn() { this.taxConfirm.set(true); }
  protected saveTax(on: boolean) {
    this.taxConfirm.set(false);
    void this.act('tax', () => firstValueFrom(this.api.updateSettings({ taxEnabled: on })), on ? 'admin.billing.taxSavedOn' : 'admin.billing.taxSavedOff', 'admin.err.save');
  }

  protected saveCredits(b: Partial<AdminBillingSettings>) { void this.act('credits', () => firstValueFrom(this.api.updateSettings(b)), 'admin.credits.saved', 'admin.err.save'); }

  protected removePrice() { const p = this.removing(); if (p) void this.act(`remove:${p.stripePriceId}`, () => firstValueFrom(this.api.removePrice(p.stripePriceId)), 'admin.billing.priceRemoved', 'admin.err.delete'); }

  protected saveSettings(ev: Event) {
    ev.preventDefault();
    const errors: Record<string, string> = {};
    const cur = this.currency().trim().toLowerCase();
    if (!/^[a-z]{3}$/.test(cur)) errors['currency'] = this.t('admin.billing.currencyInvalid');
    const read = (which: PlanQuota, q: Q): AdminLimits => {
      const out: AdminLimits = {};
      for (const k of QUOTAS) { const v = parseLimit(q[k]); if (v === undefined) errors[`${which}.${k}`] = this.t('admin.plans.limitInvalid'); else if (v !== null) out[k] = v; }
      return out;
    };
    const freeLimits = read('free', this.free()), starterLimits = read('starter', this.starter()), premiumLimits = read('premium', this.premium()), enterpriseLimits = read('enterprise', this.enterprise());
    this.settingsErrors.set(errors);
    if (Object.keys(errors).length) return;
    void this.act('settings', () => firstValueFrom(this.api.updateSettings({ defaultCurrency: cur, freeLimits, starterLimits, premiumLimits, enterpriseLimits })), 'admin.billing.settingsSaved', 'admin.err.save');
  }
}
