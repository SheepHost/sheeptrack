import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Button, Input } from '../../ui';
import { Select } from '../../ui/select';
import { AdminBillingSettings } from './admin.api';
import { PackDraft, parsePacks, parseRates, toMajor } from './admin-credits.logic';

type RateKey = 'events_per_1000' | 'replay_session' | 'replay_100mb';
const RATE_KEYS: RateKey[] = ['events_per_1000', 'replay_session', 'replay_100mb'];
const MAX_PACKS = 6;

/**
 * Administration > Billing: the credit packs (points and a price per currency, in major units: "10" or "10.50"; an empty cell is not sold
 * in that currency), the points per unit of extra usage, and the tax behavior of the pack prices when Stripe Tax is on.
 */
@Component({
  selector: 'st-admin-credits-settings',
  imports: [Button, Input, Select],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="b-credits" data-test="admin-credits">
      <h2 id="b-credits">{{ t('admin.credits.settings') }}</h2>
      <p class="muted small">{{ t('admin.credits.settingsHint') }}</p>
      <form class="stack" (submit)="save($event)" novalidate>
        <fieldset class="stack"><legend>{{ t('admin.credits.packs') }}</legend>
          @for (p of packs(); track $index; let i = $index) {
            <div class="pack" [attr.data-test]="'pack-row-' + i">
              <st-input [label]="t('admin.credits.packId')" [value]="p.id" (valueChange)="setPack(i, 'id', $event)" [error]="err(i + '.id')" />
              <st-input [label]="t('admin.credits.packPoints')" inputmode="numeric" [value]="p.points" (valueChange)="setPack(i, 'points', $event)" [error]="err(i + '.points')" />
              @for (c of currencies(); track c) {
                <st-input [label]="t('admin.credits.packPrice', { currency: c.toUpperCase() })" inputmode="decimal" [value]="p.prices[c] ?? ''" (valueChange)="setPrice(i, c, $event)" [error]="err(i + '.' + c)" />
              }
              <button st-button variant="ghost" size="sm" type="button" (click)="removePack(i)" [attr.aria-label]="t('admin.credits.removePack', { n: i + 1 })">{{ t('admin.credits.remove') }}</button>
              @if (err(i + '.price')) { <p class="err small" role="alert">{{ err(i + '.price') }}</p> }
            </div>
          }
          @if (!packs().length) { <p class="muted small">{{ t('admin.credits.noPacks') }}</p> }
          <div class="row">
            <button st-button variant="secondary" size="sm" type="button" [disabled]="packs().length >= max" (click)="addPack()">{{ t('admin.credits.addPack') }}</button>
            <st-input class="cur" [label]="t('admin.credits.addCurrency')" placeholder="gbp" [value]="newCurrency()" (valueChange)="newCurrency.set($event)" [error]="currencyError()" />
            <button st-button variant="secondary" size="sm" type="button" (click)="addCurrency()">{{ t('admin.credits.addCurrencyOk') }}</button>
          </div>
        </fieldset>
        <fieldset class="stack"><legend>{{ t('admin.credits.rates') }}</legend>
          <div class="three">
            @for (k of rateKeys; track k) {
              <st-input [label]="t('admin.credits.rate.' + k)" inputmode="numeric" [value]="rates()[k]" (valueChange)="setRate(k, $event)" [error]="err(k)" />
            }
          </div>
        </fieldset>
        <st-select [label]="t('admin.credits.taxBehavior')" [options]="taxOptions()" [value]="taxBehavior()" (valueChange)="taxBehavior.set($any($event))" />
        <div class="row"><button st-button variant="primary" type="submit" data-test="save-credits" [loading]="busy()" [disabled]="busy()">{{ t('admin.save') }}</button></div>
      </form>
    </section>
  `,
  styles: `
    h2 { margin: 0; } p { margin: 0; } fieldset { border: 0; padding: 0; margin: 0; min-width: 0; } legend { font-weight: 600; padding: 0; margin-bottom: var(--sp-2); }
    .pack { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr)); align-items: end; padding-bottom: var(--sp-3); border-bottom: 1px solid var(--border); }
    .pack .err { grid-column: 1 / -1; color: var(--danger-text); }
    .row { display: flex; gap: var(--sp-3); align-items: end; flex-wrap: wrap; } .cur { width: 8rem; }
    .three { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--sp-3); }
  `,
})
export class AdminCreditsSettings {
  readonly settings = input<AdminBillingSettings | null>(null);
  readonly busy = input(false);
  readonly saved = output<Partial<AdminBillingSettings>>();
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly max = MAX_PACKS;
  protected readonly rateKeys = RATE_KEYS;
  protected readonly packs = signal<PackDraft[]>([]);
  protected readonly extraCurrencies = signal<string[]>([]);
  protected readonly rates = signal<Record<RateKey, string>>({ events_per_1000: '', replay_session: '', replay_100mb: '' });
  protected readonly taxBehavior = signal<'exclusive' | 'inclusive'>('exclusive');
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly newCurrency = signal('');
  protected readonly currencyError = signal('');
  protected readonly taxOptions = computed(() => (['exclusive', 'inclusive'] as const).map((v) => ({ value: v, label: this.t('admin.credits.tax.' + v) })));
  /** Columns: the currencies of the packs, the default currency and the ones added here. */
  protected readonly currencies = computed(() => {
    const s = new Set<string>([(this.settings()?.defaultCurrency ?? 'eur').toLowerCase(), ...this.packs().flatMap((p) => Object.keys(p.prices)), ...this.extraCurrencies()]);
    return [...s].sort((a, b) => (a < b ? -1 : 1)); // code-unit order, as the default sort (a Set holds no two equal codes)
  });

  constructor() {
    // A fresh read from the server (after a save, or another tab) replaces the form.
    effect(() => {
      const s = this.settings();
      untracked(() => {
        this.packs.set((s?.creditPacks ?? []).map((p) => ({ id: p.id, points: String(p.points), prices: Object.fromEntries(Object.entries(p.prices).map(([c, m]) => [c, toMajor(m, c)])) })));
        const r = s?.creditRates;
        this.rates.set({ events_per_1000: r ? String(r.events_per_1000) : '', replay_session: r ? String(r.replay_session) : '', replay_100mb: r ? String(r.replay_100mb) : '' });
        this.taxBehavior.set(s?.creditTaxBehavior === 'inclusive' ? 'inclusive' : 'exclusive');
        this.errors.set({});
      });
    });
  }

  protected err(k: string) { const e = this.errors()[k]; return e ? this.t(e) : ''; }
  protected setPack(i: number, k: 'id' | 'points', v: string) { this.packs.update((ps) => ps.map((p, j) => (j === i ? { ...p, [k]: v } : p))); }
  protected setPrice(i: number, c: string, v: string) { this.packs.update((ps) => ps.map((p, j) => (j === i ? { ...p, prices: { ...p.prices, [c]: v } } : p))); }
  protected setRate(k: RateKey, v: string) { this.rates.update((r) => ({ ...r, [k]: v })); }
  protected addPack() { if (this.packs().length < MAX_PACKS) this.packs.update((ps) => [...ps, { id: '', points: '', prices: {} }]); }
  protected removePack(i: number) { this.packs.update((ps) => ps.filter((_, j) => j !== i)); this.errors.set({}); }
  protected addCurrency() {
    const c = this.newCurrency().trim().toLowerCase();
    if (!/^[a-z]{3}$/.test(c)) { this.currencyError.set(this.t('admin.billing.currencyInvalid')); return; }
    this.currencyError.set('');
    if (!this.currencies().includes(c)) this.extraCurrencies.update((x) => [...x, c]);
    this.newCurrency.set('');
  }

  protected save(ev: Event) {
    ev.preventDefault();
    const p = parsePacks(this.packs()), r = parseRates(this.rates());
    this.errors.set({ ...(p.ok ? {} : p.errors), ...(r.ok ? {} : r.errors) });
    if (!p.ok || !r.ok) return;
    this.saved.emit({ creditPacks: p.packs, creditRates: r.rates, creditTaxBehavior: this.taxBehavior() });
  }
}
