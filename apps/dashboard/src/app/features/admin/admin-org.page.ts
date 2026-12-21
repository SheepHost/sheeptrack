import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { firstValueFrom, map } from 'rxjs';
import { I18n } from '../../core/i18n';
import { AdminOrgCredits } from './admin-org-credits';
import { Badge, Button, ConfirmSheet, Input, Option, Select, Skeleton, Toasts } from '../../ui';
import { LoadError } from '../observe/load-error';
import { AdminApi, AdminOrgDetail } from './admin.api';
import { formatBytes, isStripeUrl, usageLines, validDate } from './admin.logic';
import { AdminJournal, actionLabel, errorText, subscriptionTone } from './admin-common';

type Action = 'plan' | 'suspend' | 'reactivate' | 'delete' | 'undelete' | 'impersonate';

/**
 * One organization: what it has and uses, and what the operator may do to it. Every action asks the server, then reads the sheet again
 * (what is shown is what the server holds). While one action runs, all the others are disabled: a double click does nothing twice.
 */
@Component({
  selector: 'st-admin-org',
  imports: [AdminOrgCredits, AdminJournal, Badge, Button, ConfirmSheet, Input, LoadError, RouterLink, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p class="back"><a [routerLink]="['/admin/organizations']" [queryParams]="back()">{{ t('admin.org.back') }}</a></p>
    @if (error()) {
      <st-load-error [message]="error()" (retry)="load()" />
    } @else if (!d()) {
      <st-skeleton [loading]="true" [lines]="8" />
    } @else {
      @let o = d()!;
      <header class="title">
        <h2 data-test="org-name">{{ o.name }}</h2>
        <st-badge [tone]="o.status === 'active' ? 'success' : 'warning'" data-test="org-status">{{ t('admin.status.' + o.status) }}</st-badge>
        @if (o.deletionScheduledAt) { <st-badge tone="danger" data-test="org-deleting">{{ t('admin.org.deleting') }}</st-badge> }
        <span class="mono small muted">{{ o.id }}</span>
      </header>
      @if (o.deletionScheduledAt) {
        <p class="card notice" role="status" data-test="deletion-notice">{{ t('admin.org.deletionPending', { date: date(o.deletionScheduledAt) }) }}</p>
      }

      <div class="cols">
        <section class="card stack" aria-labelledby="o-sub">
          <h3 id="o-sub">{{ t('admin.org.subscription') }}</h3>
          <dl class="kv">
            <dt>{{ t('admin.col.plan') }}</dt><dd>{{ o.plan?.name ?? t('admin.noPlan') }}</dd>
            <dt>{{ t('admin.col.billing') }}</dt><dd><st-badge [tone]="tone(o.billing.status)" data-test="billing-status">{{ t('admin.billing.' + o.billing.status) }}</st-badge></dd>
            @if (o.billing.currency) { <dt>{{ t('admin.org.currency') }}</dt><dd>{{ o.billing.currency.toUpperCase() }}</dd> }
            @if (hasDate(o.billing.currentPeriodEnd)) { <dt>{{ t(o.billing.cancelAtPeriodEnd ? 'admin.org.endsOn' : 'admin.org.renewsOn') }}</dt><dd class="num">{{ date(o.billing.currentPeriodEnd) }}</dd> }
            <dt>{{ t('admin.org.billingPlan') }}</dt><dd>{{ t('org.billing.plan.' + o.billing.billingPlan) }}</dd>
            @if (o.billing.seats != null) { <dt>{{ t('admin.org.seats') }}</dt><dd class="num">{{ i18n.number(o.billing.seats) }}</dd> }
            <dt>{{ t('admin.org.modules') }}</dt><dd>{{ o.billing.modules.length ? modules(o.billing.modules) : t('admin.none') }}</dd>
            <dt>{{ t('admin.org.created') }}</dt><dd class="num">{{ date(o.createdAt) }}</dd>
            <dt>{{ t('admin.org.projects') }}</dt><dd class="num">{{ i18n.number(o.projects) }}</dd>
          </dl>
          @if (stripeLinks().length) {
            <p class="row">
              @for (l of stripeLinks(); track l.key) { <a [href]="l.url" target="_blank" rel="noopener noreferrer" [attr.data-test]="'stripe-' + l.key">{{ t('admin.org.stripe.' + l.key) }}<span class="sr-only"> {{ t('admin.newTab') }}</span></a> }
              @if (o.billing.mode === 'test') { <st-badge tone="warning">{{ t('admin.mode.test') }}</st-badge> }
            </p>
          } @else { <p class="muted small">{{ t('admin.org.noStripe') }}</p> }
        </section>

        <section class="card stack" aria-labelledby="o-use">
          <h3 id="o-use">{{ t('admin.org.usage', { period: o.period }) }}</h3>
          <ul class="usage" role="list">
            @for (u of usage(); track u.key) {
              <li>
                <div class="between"><span>{{ t('admin.usage.' + u.key) }}</span><span class="num small" [class.warn]="u.tone === 'warn'" [class.over]="u.tone === 'danger'">{{ amount(u.key, u.used) }} / {{ u.limit === null ? t('admin.noLimit') : amount(u.key, u.limit) }}</span></div>
                @if (u.pct !== null) { <div class="bar" role="progressbar" [attr.aria-label]="t('admin.usage.' + u.key)" aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="u.pct" [attr.data-tone]="u.tone"><span [style.width.%]="u.pct"></span></div> }
              </li>
            }
          </ul>
          <p class="muted small">{{ t('admin.org.limitsNote') }}</p>
        </section>
      </div>

      @if (o.credits; as c) { <st-admin-org-credits [orgId]="o.id" [balance]="c.balance" [enabled]="c.enabled" (changed)="load()" /> }

      <section class="card stack" aria-labelledby="o-act">
        <h3 id="o-act">{{ t('admin.org.actions') }}</h3>

        <div class="act">
          <st-select [label]="t('admin.org.changePlan')" [options]="planOptions()" [value]="planChoice()" (valueChange)="planChoice.set($event)" />
          <button st-button type="button" [loading]="busy() === 'plan'" [disabled]="!!busy() || planChoice() === currentPlan()" (click)="changePlan()" data-test="apply-plan">{{ t('admin.org.applyPlan') }}</button>
        </div>

        <div class="act">
          <p class="grow">
            <strong>{{ t(o.status === 'active' ? 'admin.org.suspend' : 'admin.org.reactivate') }}</strong><br>
            <span class="muted small">{{ t(o.status === 'active' ? 'admin.org.suspendHint' : 'admin.org.reactivateHint') }}</span>
          </p>
          @if (o.status === 'active') {
            <button st-button type="button" variant="danger" [loading]="busy() === 'suspend'" [disabled]="!!busy()" (click)="ask.set('suspend')" data-test="suspend">{{ t('admin.org.suspend') }}</button>
          } @else {
            <button st-button type="button" [loading]="busy() === 'reactivate'" [disabled]="!!busy()" (click)="run('reactivate')" data-test="reactivate">{{ t('admin.org.reactivate') }}</button>
          }
        </div>

        <div class="act">
          <p class="grow">
            <strong>{{ t('admin.org.impersonate') }}</strong><br>
            @if (!o.supportGrant) { <span class="muted small" data-test="no-grant">{{ t('admin.org.noGrant') }}</span> }
            @else if (!o.members.length) { <span class="muted small">{{ t('admin.org.noMembers') }}</span> }
            @else { <span class="muted small">{{ t('admin.org.grantUntil', { date: date(o.supportGrant.expiresAt) }) }}</span> }
          </p>
          @if (o.supportGrant && o.members.length) {
            <st-select [label]="t('admin.org.asMember')" [options]="memberOptions()" [value]="member()" (valueChange)="member.set($event)" />
          }
          <button st-button type="button" [loading]="busy() === 'impersonate'" [disabled]="!!busy() || !o.supportGrant || !member()" (click)="ask.set('impersonate')" data-test="impersonate">{{ t('admin.org.impersonateBtn') }}</button>
        </div>

        <div class="act">
          <p class="grow">
            <strong>{{ t(o.deletionScheduledAt ? 'admin.org.deleteCancelTitle' : 'admin.org.deleteTitle') }}</strong><br>
            <span class="muted small">{{ t(o.deletionScheduledAt ? 'admin.org.deleteCancelHint' : 'admin.org.deleteHint') }}</span>
            @if (!o.deletionScheduledAt && o.billing.hasSubscription && o.billing.status !== 'canceled' && !o.billing.cancelAtPeriodEnd) { <br><span class="warn small">{{ t('admin.org.deleteSub') }}</span> }
          </p>
          @if (o.deletionScheduledAt) {
            <button st-button type="button" [loading]="busy() === 'undelete'" [disabled]="!!busy()" (click)="run('undelete')" data-test="undelete">{{ t('admin.org.deleteCancel') }}</button>
          } @else {
            <st-input [label]="t('admin.org.grace')" inputmode="numeric" [value]="grace()" (valueChange)="grace.set($event)" [error]="graceError()" />
            <button st-button type="button" variant="danger" [loading]="busy() === 'delete'" [disabled]="!!busy() || !!graceError()" (click)="ask.set('delete')" data-test="delete">{{ t('admin.org.deleteBtn') }}</button>
          }
        </div>
      </section>

      <section class="card stack" aria-labelledby="o-mem">
        <h3 id="o-mem">{{ t('admin.org.members', { n: o.members.length }) }}</h3>
        @if (o.members.length) {
          <table>
            <caption class="sr-only">{{ t('admin.org.members', { n: o.members.length }) }}</caption>
            <thead><tr><th scope="col">{{ t('admin.org.member') }}</th><th scope="col">{{ t('admin.org.role') }}</th></tr></thead>
            <tbody>@for (m of o.members; track m.userId) { <tr><td>{{ m.email }}@if (m.name) { <span class="muted small"> {{ m.name }}</span> }</td><td><st-badge>{{ t('role.' + m.role) }}</st-badge></td></tr> }</tbody>
          </table>
        } @else { <p class="muted">{{ t('admin.org.noMembers') }}</p> }
      </section>

      <section class="card stack" aria-labelledby="o-jr">
        <h3 id="o-jr">{{ t('admin.org.journal') }}</h3>
        <st-admin-journal [items]="o.operatorJournal" [hideOrg]="true" />
        @if (o.audit.length) {
          <h3>{{ t('admin.org.ownJournal') }}</h3>
          <table>
            <caption class="sr-only">{{ t('admin.org.ownJournal') }}</caption>
            <thead><tr><th scope="col">{{ t('admin.journal.when') }}</th><th scope="col">{{ t('admin.journal.who') }}</th><th scope="col">{{ t('admin.journal.what') }}</th></tr></thead>
            <tbody>@for (a of o.audit; track a.id) { <tr><td class="num nowrap">{{ date(a.ts) }}</td><td class="wrap">{{ who(a.actor) }}</td><td>{{ action(a.action) }}</td></tr> }</tbody>
          </table>
        }
      </section>

      <st-confirm-sheet [open]="ask() === 'suspend'" (openChange)="$event || closeAsk('suspend')" [title]="t('admin.org.suspend')" [message]="t('admin.org.suspendConfirm', { name: o.name })"
        [danger]="true" [confirmLabel]="t('admin.org.suspend')" (confirmed)="run('suspend')" />
      <st-confirm-sheet [open]="ask() === 'impersonate'" (openChange)="$event || closeAsk('impersonate')" [title]="t('admin.org.impersonate')"
        [message]="t('admin.org.impersonateConfirm', { email: memberEmail(), name: o.name })" [danger]="true" [confirmLabel]="t('admin.org.impersonateBtn')" (confirmed)="run('impersonate')" />
      <st-confirm-sheet [open]="ask() === 'delete'" (openChange)="$event || closeAsk('delete')" [title]="t('admin.org.deleteTitle')"
        [message]="t('admin.org.deleteConfirm', { name: o.name, days: graceLabel() })" [danger]="true" [requireText]="o.name" [confirmLabel]="t('admin.org.deleteBtn')" (confirmed)="run('delete')" />
    }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    .back { margin: 0; } .title { display: flex; flex-wrap: wrap; gap: var(--sp-3); align-items: center; } h2 { font-size: var(--fs-22, 1.375rem); }
    .mono { font-family: var(--font-mono); overflow-wrap: anywhere; } .notice { color: var(--danger-text); margin: 0; border: 1px solid var(--danger); }
    .cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); gap: var(--sp-4); }
    .kv { display: grid; grid-template-columns: auto 1fr; gap: var(--sp-2) var(--sp-5); margin: 0; } .kv dd { margin: 0; text-align: right; overflow-wrap: anywhere; } .kv dt { color: var(--text-2); }
    .usage { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); } .between { display: flex; justify-content: space-between; gap: var(--sp-3); flex-wrap: wrap; }
    .bar { height: 8px; border-radius: 4px; background: var(--border); overflow: hidden; margin-top: var(--sp-1); }
    .bar span { display: block; height: 100%; background: var(--primary); } .bar[data-tone='warn'] span { background: var(--warning); } .bar[data-tone='danger'] span { background: var(--danger); }
    /* .over, not .danger: the danger buttons carry a .danger class, and this rule painted their label the colour of their fill */
    .warn { color: var(--warning); } .over { color: var(--danger-text); font-weight: 600; } p { margin: 0; }
    .act { display: flex; flex-wrap: wrap; gap: var(--sp-3) var(--sp-4); align-items: end; padding-top: var(--sp-3); border-top: 1px solid var(--border); } .act:first-of-type { border-top: 0; padding-top: 0; }
    .act .grow { flex: 1 1 18rem; align-self: center; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-15); } th { text-align: left; font-size: var(--fs-13); font-weight: 500; color: var(--text-2); padding: var(--sp-2) 0; border-bottom: 1px solid var(--border); }
    .wrap { overflow-wrap: anywhere; } td { padding: var(--sp-2) var(--sp-3) var(--sp-2) 0; border-bottom: 1px solid var(--border); vertical-align: top; } tr:last-child td { border-bottom: 0; } .nowrap { white-space: nowrap; }
  `,
})
export class AdminOrgPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  private readonly route = inject(ActivatedRoute);
  protected readonly id = toSignal(this.route.paramMap.pipe(map((p) => p.get('id') ?? '')), { initialValue: '' });
  /** Where "back to the list" goes: the list as it was left (filters, page), kept by the browser history through the `from` parameter. */
  protected readonly back = computed(() => { const f = this.route.snapshot.queryParamMap.get('from'); return f ? Object.fromEntries(new URLSearchParams(f)) : {}; });

  protected readonly d = signal<AdminOrgDetail | null>(null);
  protected readonly error = signal('');
  protected readonly busy = signal<Action | null>(null);
  protected readonly ask = signal<Action | null>(null);
  protected readonly planChoice = signal('');
  protected readonly member = signal('');
  protected readonly grace = signal('');
  private readonly plans = signal<{ id: string; name: string }[]>([]);
  protected readonly tone = subscriptionTone;

  protected readonly currentPlan = computed(() => this.d()?.plan?.id ?? 'none');
  protected readonly planOptions = computed<Option[]>(() => [{ value: 'none', label: this.t('admin.noPlan') }, ...this.plans().map((p) => ({ value: p.id, label: p.name }))]);
  protected readonly memberOptions = computed<Option[]>(() => (this.d()?.members ?? []).map((m) => ({ value: m.userId, label: `${m.email} (${this.t('role.' + m.role)})` })));
  protected readonly memberEmail = computed(() => this.d()?.members.find((m) => m.userId === this.member())?.email ?? '');
  protected readonly usage = computed(() => (this.d() ? usageLines(this.d()!.usage, this.d()!.limits) : []));
  protected readonly graceError = computed(() => { const g = this.grace().trim(); return g === '' || (/^\d{1,2}$/.test(g) && +g <= 90) ? '' : this.t('admin.org.graceInvalid'); });
  protected readonly graceLabel = computed(() => (this.grace().trim() === '' ? this.t('admin.org.graceDefault') : this.grace().trim()));
  protected readonly stripeLinks = computed(() => {
    const b = this.d()?.billing;
    return [{ key: 'customer', url: b?.customerUrl }, { key: 'subscription', url: b?.subscriptionUrl }].filter((l): l is { key: string; url: string } => isStripeUrl(l.url));
  });

  constructor() {
    firstValueFrom(this.api.plans()).then((p) => this.plans.set(p.map(({ id, name }) => ({ id, name }))), () => undefined);
    // The sheet follows the address: another organization (Back/Forward) loads its own data, never the previous one's.
    effect(() => { const id = this.id(); if (id) untracked(() => { this.d.set(null); void this.load(); }); });
  }

  /** A member by e-mail, like the journal above; an API key or a member who left as stored. */
  protected who(actor: string) { return this.d()?.members.find((m) => actor === `user:${m.userId}`)?.email ?? actor; }
  protected date(d: string | null | undefined) { return validDate(d) ? this.i18n.date(d!) : '-'; }
  protected hasDate(d: string | null | undefined) { return validDate(d); }
  protected action(a: string) { return actionLabel(this.t, a); }
  protected modules(keys: string[]) { return keys.map((k) => { const s = this.t(`admin.module.${k}`); return s === `admin.module.${k}` ? k : s; }).join(', '); }
  protected amount(key: string, n: number) { return key === 'replay_bytes' ? formatBytes(this.i18n.lang(), n) : this.i18n.number(n); }
  protected closeAsk(a: Action) { if (this.ask() === a) this.ask.set(null); }

  protected async load() {
    const id = this.id();
    this.error.set('');
    try {
      const o = await firstValueFrom(this.api.org(id));
      if (id !== this.id()) return;
      this.d.set(o); this.planChoice.set(o.plan?.id ?? 'none');
      if (!o.members.some((m) => m.userId === this.member())) this.member.set(o.members.find((m) => m.role === 'owner')?.userId ?? o.members[0]?.userId ?? '');
    } catch (e) {
      if (id !== this.id()) return;
      const msg = errorText(this.t, e, 'admin.err.load');
      if (this.d()) this.toasts.show(msg, 'error'); else this.error.set(msg); // a refresh that fails keeps the sheet already shown
    }
  }

  protected changePlan() { void this.run('plan'); }

  /** Runs one action: the others are locked until it ends, the answer is shown as a message, then the sheet is read again. */
  protected async run(a: Action) {
    const o = this.d();
    if (!o || this.busy()) return;
    this.busy.set(a);
    let leaving = false;
    try {
      switch (a) {
        case 'plan': await firstValueFrom(this.api.updateOrg(o.id, { planId: this.planChoice() === 'none' ? null : this.planChoice() })); break;
        case 'suspend': await firstValueFrom(this.api.updateOrg(o.id, { status: 'suspended' })); break;
        case 'reactivate': await firstValueFrom(this.api.updateOrg(o.id, { status: 'active' })); break;
        case 'delete': await firstValueFrom(this.api.scheduleDeletion(o.id, this.grace().trim() === '' ? undefined : +this.grace())); break;
        case 'undelete': await firstValueFrom(this.api.cancelDeletion(o.id)); break;
        case 'impersonate':
          await firstValueFrom(this.api.impersonate(o.id, this.member()));
          // The new session belongs to the member: nothing cached from the operator's own session may stay on screen, so a full reload.
          leaving = true; // the button stays busy until the page is replaced
          window.location.assign('/overview');
          return;
      }
      this.toasts.show(this.t(`admin.done.${a}`), 'success');
    } catch (e) { this.toasts.show(errorText(this.t, e, `admin.err.${a}`), 'error'); }
    finally { if (!leaving) this.busy.set(null); }
    // A failed action may still have changed something (a timeout after the write): the sheet is always read again.
    await this.load();
  }
}
