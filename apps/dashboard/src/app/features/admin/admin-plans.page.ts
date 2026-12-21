import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, EmptyState, Input, Sheet, Skeleton, Toasts, Toggle } from '../../ui';
import { LoadError } from '../observe/load-error';
import { formatMoney, minorDigits } from '../organization/billing.logic';
import { AdminApi, AdminPlan, AdminPlanInput } from './admin.api';
import { PLAN_LIMIT_KEYS, formatBytes, parseLimit, parsePrice, parsePriceId, priceToText } from './admin.logic';
import { errorText } from './admin-common';

const FEATURE_KEY = /^[a-z][a-z0-9_]{0,39}$/;
type Limits = Record<(typeof PLAN_LIMIT_KEYS)[number], string>;
const emptyLimits = (): Limits => Object.fromEntries(PLAN_LIMIT_KEYS.map((k) => [k, ''])) as Limits;

/** Plans: name, limits, features, Stripe price and displayed price. Deleting a plan that organizations use is refused by the server, with their number. */
@Component({
  selector: 'st-admin-plans',
  imports: [Badge, Button, ConfirmSheet, EmptyState, Input, LoadError, Sheet, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" aria-labelledby="pl-title">
      <div class="page-head">
        <h2 id="pl-title">{{ t('admin.tab.plans') }}</h2>
        <button st-button variant="primary" type="button" (click)="openNew()" data-test="new-plan">{{ t('admin.plans.new') }}</button>
      </div>
      <p class="muted small">{{ t('admin.plans.currencyNote', { currency: currency().toUpperCase() }) }}</p>

      @if (error()) {
        <st-load-error [message]="error()" (retry)="load()" />
      } @else if (!plans()) {
        <st-skeleton [loading]="true" [lines]="5" />
      } @else if (!plans()!.length) {
        <st-empty-state [title]="t('admin.plans.none')" [description]="t('admin.plans.noneText')"><button st-button type="button" (click)="openNew()">{{ t('admin.plans.new') }}</button></st-empty-state>
      } @else {
        <div class="scroll" tabindex="0" [attr.aria-label]="t('admin.tab.plans')">
          <table>
            <caption class="sr-only">{{ t('admin.tab.plans') }}</caption>
            <thead><tr>
              <th scope="col">{{ t('admin.plans.name') }}</th><th scope="col" class="num">{{ t('admin.plans.price') }}</th><th scope="col">{{ t('admin.plans.limits') }}</th>
              <th scope="col">{{ t('admin.plans.features') }}</th><th scope="col">{{ t('admin.plans.stripe') }}</th><th scope="col" class="num">{{ t('admin.ov.orgsCount') }}</th><th scope="col"><span class="sr-only">{{ t('admin.actions') }}</span></th>
            </tr></thead>
            <tbody>
              @for (p of plans()!; track p.id) {
                <tr data-test="plan-row">
                  <td><strong>{{ p.name }}</strong></td>
                  <td class="num">{{ p.monthlyPriceCents == null ? '-' : money(p.monthlyPriceCents) }}</td>
                  <td class="small lim"><ul class="limits">@for (l of limitsList(p); track $index) { <li>{{ l }}</li> }</ul></td>
                  <td class="feats">@for (f of featureList(p); track f.key) { <st-badge [tone]="f.on ? 'success' : 'neutral'">{{ f.key }}{{ f.on ? '' : ' ' + t('admin.plans.off') }}</st-badge> } @empty { <span class="muted">-</span> }</td>
                  <td class="mono small sid" [attr.data-label]="t('admin.plans.stripe')">{{ p.stripePriceId ?? '-' }}</td>
                  <td class="num cnt" [attr.data-label]="t('admin.ov.orgsCount')">{{ i18n.number(p._count.organizations) }}</td>
                  <td class="acts">
                    <button st-button size="sm" type="button" [disabled]="!!busy()" (click)="openEdit(p)">{{ t('admin.edit') }}</button>
                    <button st-button size="sm" variant="danger" type="button" [disabled]="!!busy()" (click)="removing.set(p)">{{ t('admin.delete') }}</button>
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </section>

    <st-sheet [(open)]="formOpen" [title]="t(editing() ? 'admin.plans.edit' : 'admin.plans.new')">
      <form class="stack" (submit)="save($event)" novalidate>
        <st-input [label]="t('admin.plans.name')" [required]="true" [(value)]="name" [error]="errors()['name'] ?? ''" />
        <div class="two">
          <st-input [label]="t('admin.plans.priceField', { currency: currency().toUpperCase() })" inputmode="decimal" [(value)]="price" [error]="errors()['price'] ?? ''" />
          <st-input [label]="t('admin.plans.stripePrice')" placeholder="price_…" [(value)]="priceId" [error]="errors()['priceId'] ?? ''" />
        </div>
        <fieldset class="stack">
          <legend>{{ t('admin.plans.limits') }}</legend>
          <p class="muted small">{{ t('admin.plans.limitsHint') }}</p>
          <div class="two">
            @for (k of limitKeys; track k) { <st-input [label]="t('admin.limit.' + k)" inputmode="numeric" [value]="limits()[k]" (valueChange)="setLimit(k, $event)" [error]="errors()['limit.' + k] ?? ''" /> }
          </div>
        </fieldset>
        <fieldset class="stack">
          <legend>{{ t('admin.plans.features') }}</legend>
          @for (f of features(); track f.key) {
            <div class="feat"><span>{{ f.key }}</span><st-toggle [label]="f.key" [checked]="f.on" (checkedChange)="setFeature(f.key, $event)" /></div>
          }
          <div class="feat-add">
            <st-input [label]="t('admin.plans.addFeature')" placeholder="sso" [(value)]="newFeature" [error]="errors()['feature'] ?? ''" />
            <button st-button type="button" (click)="addFeature()">{{ t('admin.plans.add') }}</button>
          </div>
        </fieldset>
        @if (formError()) { <p class="err" role="alert">{{ formError() }}</p> }
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy() === 'save'" [disabled]="!!busy()">{{ t('admin.save') }}</button></div>
      </form>
    </st-sheet>

    <st-confirm-sheet [open]="!!removing()" (openChange)="$event || removing.set(null)" [title]="t('admin.plans.delete')"
      [message]="removing() && removing()!._count.organizations ? t('admin.plans.deleteUsed', { name: removing()!.name, n: removing()!._count.organizations }) : t('admin.plans.deleteConfirm', { name: removing()?.name ?? '' })"
      [danger]="true" [confirmLabel]="t('admin.delete')" (confirmed)="remove()" />
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    /* position: relative: the sr-only "Actions" header stays inside the scroller instead of widening the page */
    .scroll { overflow-x: auto; position: relative; } table { width: 100%; border-collapse: collapse; font-size: var(--fs-15); }
    .limits { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; } td.lim { min-width: 13rem; }
    td.sid { white-space: nowrap; }
    th { text-align: left; font-size: var(--fs-13); font-weight: 500; color: var(--text-2); padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--border); white-space: nowrap; }
    td { padding: var(--sp-3); border-bottom: 1px solid var(--border); vertical-align: top; } tr:last-child td { border-bottom: 0; } :is(th, td):first-child { padding-left: 0; } :is(th, td):last-child { padding-right: 0; }
    .num { text-align: right; white-space: nowrap; } .mono { font-family: var(--font-mono); overflow-wrap: anywhere; } .acts { display: grid; gap: var(--sp-2); justify-items: end; }
    /* Phones and small tablets: one card per plan instead of a 7-column table */
    @media (max-width: 720px) {
      thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      table, tbody { display: block; }
      tr { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: var(--sp-2) var(--sp-3); padding: var(--sp-3) 0; border-bottom: 1px solid var(--border); }
      tr:last-child { border-bottom: 0; }
      td, :is(th, td):first-child, :is(th, td):last-child { display: block; padding: 0; border: 0; }
      td.lim, td.feats, td.sid, td.cnt, td.acts { grid-column: 1 / -1; min-width: 0; text-align: left; }
      td.sid { white-space: normal; overflow-wrap: anywhere; }
      td[data-label]::before { content: attr(data-label); margin-inline-end: var(--sp-2); color: var(--text-2); }
      .acts { display: flex; flex-wrap: wrap; justify-content: flex-start; }
    }
    st-badge { margin: 0 var(--sp-1) var(--sp-1) 0; } p { margin: 0; }
    .two { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 11rem), 1fr)); gap: var(--sp-3); }
    fieldset { border: 0; padding: 0; margin: 0; min-width: 0; } legend { font-weight: 600; padding: 0; margin-bottom: var(--sp-2); }
    .feat { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); min-height: var(--hit); border-bottom: 1px solid var(--border); font-family: var(--font-mono); font-size: var(--fs-13); }
    .feat-add { display: flex; gap: var(--sp-3); align-items: end; } .feat-add st-input { flex: 1; } .err { color: var(--danger-text); }
  `,
})
export class AdminPlansPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  protected readonly limitKeys = PLAN_LIMIT_KEYS;

  protected readonly plans = signal<AdminPlan[] | null>(null);
  protected readonly error = signal('');
  protected readonly currency = signal('eur');
  protected readonly busy = signal<'save' | 'delete' | null>(null);
  protected readonly removing = signal<AdminPlan | null>(null);
  protected readonly formOpen = signal(false);
  protected readonly editing = signal<AdminPlan | null>(null);
  protected readonly name = signal('');
  protected readonly price = signal('');
  protected readonly priceId = signal('');
  protected readonly limits = signal<Limits>(emptyLimits());
  protected readonly features = signal<{ key: string; on: boolean }[]>([]);
  protected readonly newFeature = signal('');
  protected readonly errors = signal<Partial<Record<string, string>>>({});
  protected readonly formError = signal('');

  constructor() {
    void this.load();
    firstValueFrom(this.api.billingStatus()).then((s) => this.currency.set(s.defaultCurrency || 'eur'), () => undefined);
  }

  protected money(cents: number) { return formatMoney(this.i18n.lang(), this.currency(), cents); }
  /** 9,99 in EUR, 999 in JPY: an amount the field accepts in this currency. */
  private example() { const d = minorDigits(this.currency()); return this.i18n.number(999 / 10 ** d, d); }
  protected featureList(p: AdminPlan) { return Object.entries(p.features ?? {}).map(([key, on]) => ({ key, on: !!on })); }
  /** One line per limit: a list reads better than a single " · " run squeezed into a narrow column. */
  protected limitsList(p: AdminPlan): string[] {
    const part = (k: string, label: string, fmt: (n: number) => string) => { const v = p.limits?.[k]; return `${label} ${typeof v === 'number' ? fmt(v) : this.t('admin.noLimit')}`; };
    const n = (v: number) => this.i18n.number(v);
    return [part('events_per_month', this.t('admin.usage.events'), n), part('replay_sessions_per_month', this.t('admin.usage.replay_sessions'), n),
      part('replay_bytes_per_month', this.t('admin.usage.replay_bytes'), (v) => formatBytes(this.i18n.lang(), v)), part('projects', this.t('admin.limit.projects'), n)];
  }

  protected async load() {
    this.error.set('');
    try { this.plans.set(await firstValueFrom(this.api.plans())); }
    catch (e) { const m = errorText(this.t, e, 'admin.err.load'); if (this.plans()) this.toasts.show(m, 'error'); else this.error.set(m); }
  }

  protected openNew() { this.openForm(null); }
  protected openEdit(p: AdminPlan) { this.openForm(p); }
  private openForm(p: AdminPlan | null) {
    this.editing.set(p); this.errors.set({}); this.formError.set(''); this.newFeature.set('');
    this.name.set(p?.name ?? ''); this.price.set(priceToText(p?.monthlyPriceCents, this.currency())); this.priceId.set(p?.stripePriceId ?? '');
    const l = emptyLimits();
    for (const k of PLAN_LIMIT_KEYS) { const v = p?.limits?.[k]; l[k] = typeof v === 'number' ? String(v) : ''; }
    this.limits.set(l);
    this.features.set(Object.entries(p?.features ?? {}).map(([key, on]) => ({ key, on: !!on })));
    this.formOpen.set(true);
  }
  protected setLimit(k: keyof Limits, v: string) { this.limits.update((l) => ({ ...l, [k]: v })); }
  protected setFeature(key: string, on: boolean) { this.features.update((l) => l.map((f) => (f.key === key ? { ...f, on } : f))); }
  protected addFeature() {
    const key = this.newFeature().trim().toLowerCase();
    if (!FEATURE_KEY.test(key)) { this.errors.update((e) => ({ ...e, feature: this.t('admin.plans.featureInvalid') })); return; }
    if (this.features().some((f) => f.key === key)) { this.errors.update((e) => ({ ...e, feature: this.t('admin.plans.featureDup') })); return; }
    this.errors.update(({ feature: _f, ...rest }) => rest);
    this.features.update((l) => [...l, { key, on: true }]); this.newFeature.set('');
  }

  /** Reads the form; `null` when a field is invalid (the messages are in `errors`). */
  private read(): AdminPlanInput | null {
    const errors: Record<string, string> = {};
    const name = this.name().trim();
    if (!name || name.length > 60) errors['name'] = this.t('admin.plans.nameInvalid');
    const price = parsePrice(this.price(), this.currency()); if (price === undefined) errors['price'] = this.t('admin.plans.priceInvalid', { example: this.example() });
    const priceId = parsePriceId(this.priceId()); if (priceId === undefined) errors['priceId'] = this.t('admin.plans.stripeInvalid');
    const limits: Record<string, number | null> = {};
    for (const k of PLAN_LIMIT_KEYS) { const v = parseLimit(this.limits()[k]); if (v === undefined) errors[`limit.${k}`] = this.t('admin.plans.limitInvalid'); else if (v !== null) limits[k] = v; }
    this.errors.set(errors);
    if (Object.keys(errors).length) return null;
    return { name, monthlyPriceCents: price ?? null, stripePriceId: priceId ?? null, limits, features: Object.fromEntries(this.features().map((f) => [f.key, f.on])) };
  }

  protected async save(ev: Event) {
    ev.preventDefault();
    if (this.busy()) return;
    const body = this.read();
    if (!body) return;
    this.busy.set('save'); this.formError.set('');
    try {
      const p = this.editing();
      // A cleared limit is "unlimited": the server replaces the whole `limits` object, so a key left out disappears.
      if (p) await firstValueFrom(this.api.updatePlan(p.id, body)); else await firstValueFrom(this.api.createPlan(body));
      this.formOpen.set(false);
      this.toasts.show(this.t(p ? 'admin.plans.saved' : 'admin.plans.created'), 'success');
      await this.load();
    } catch (e) { this.formError.set(errorText(this.t, e, 'admin.err.save')); }
    finally { this.busy.set(null); }
  }

  protected async remove() {
    const p = this.removing();
    if (!p || this.busy()) return;
    this.busy.set('delete');
    try {
      await firstValueFrom(this.api.deletePlan(p.id));
      this.toasts.show(this.t('admin.plans.deleted', { name: p.name }), 'success');
    } catch (e) { this.toasts.show(errorText(this.t, e, 'admin.err.delete'), 'error'); }
    finally { this.busy.set(null); }
    await this.load(); // the number of organizations may have changed since the table was drawn
  }
}
