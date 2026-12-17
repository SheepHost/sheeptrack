import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Skeleton, Toasts } from '../../ui';
import { LoadError } from '../observe/load-error';
import { formatMoney } from '../organization/billing.logic';
import { AdminApi, AdminJournalEntry, AdminOverview } from './admin.api';
import { formatBytes } from './admin.logic';
import { AdminJournal, errorText, subscriptionTone } from './admin-common';

/** Figures of the whole instance, read from the server on each visit. Revenue is an estimate and says so. */
@Component({
  selector: 'st-admin-overview',
  imports: [AdminJournal, Badge, Button, LoadError, RouterLink, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (error()) {
      <st-load-error [message]="error()" (retry)="load()" />
    } @else if (!data()) {
      <st-skeleton [loading]="true" [lines]="8" />
    } @else {
      @let o = data()!;
      <div class="head-row">
        <h2 class="sr-only">{{ t('admin.tab.overview') }}</h2>
        <button st-button size="sm" type="button" [loading]="refreshing()" [disabled]="refreshing()" (click)="load()">{{ t('admin.refresh') }}</button>
      </div>

      <section class="grid" aria-labelledby="ov-orgs">
        <div class="card stack">
          <h2 id="ov-orgs">{{ t('admin.ov.orgs') }}</h2>
          <p class="big num" data-test="orgs-total">{{ i18n.number(o.organizations.total) }}</p>
          <dl class="kv">
            <dt>{{ t('admin.ov.active') }}</dt><dd class="num" data-test="orgs-active">{{ i18n.number(o.organizations.active) }}</dd>
            <dt>{{ t('admin.ov.suspended') }}</dt><dd class="num" data-test="orgs-suspended">{{ i18n.number(o.organizations.suspended) }}</dd>
            <dt>{{ t('admin.ov.deleting') }}</dt><dd class="num" data-test="orgs-deleting">{{ i18n.number(o.organizations.deleting) }}</dd>
          </dl>
          <a [routerLink]="['/admin/organizations']">{{ t('admin.ov.seeOrgs') }}</a>
        </div>

        <div class="card stack">
          <h2 id="ov-mrr">{{ t('admin.ov.mrr') }}</h2>
          @if (o.mrr.byCurrency.length) {
            <ul class="money" role="list" aria-labelledby="ov-mrr">
              @for (l of o.mrr.byCurrency; track l.currency) {
                <li><span class="big num" data-test="mrr">{{ money(l.currency, l.amountCents) }}</span> <span class="muted small">{{ t('admin.ov.mrrSubs', { n: l.subscriptions }) }}</span></li>
              }
            </ul>
          } @else {
            <p class="big num" data-test="mrr-none">-</p>
          }
          <p class="muted small" data-test="mrr-note">{{ t('admin.ov.mrrNote') }}</p>
          @if (o.mrr.unpriced) { <p class="warn small" role="status">{{ t('admin.ov.unpriced', { n: o.mrr.unpriced }) }}</p> }
        </div>

        <div class="card stack">
          <h2 id="ov-usage">{{ t('admin.ov.usage', { period: o.usage.period }) }}</h2>
          <dl class="kv">
            <dt>{{ t('admin.usage.events') }}</dt><dd class="num" data-test="usage-events">{{ i18n.number(o.usage.events) }}</dd>
            <dt>{{ t('admin.usage.replay_sessions') }}</dt><dd class="num" data-test="usage-replays">{{ i18n.number(o.usage.replay_sessions) }}</dd>
            <dt>{{ t('admin.usage.replay_bytes') }}</dt><dd class="num" data-test="usage-bytes">{{ bytes(o.usage.replay_bytes) }}</dd>
          </dl>
        </div>
      </section>

      <section class="grid two">
        <div class="card stack">
          <h2>{{ t('admin.ov.byPlan') }}</h2>
          <table>
            <caption class="sr-only">{{ t('admin.ov.byPlan') }}</caption>
            <thead><tr><th scope="col">{{ t('admin.col.plan') }}</th><th scope="col" class="num">{{ t('admin.ov.orgsCount') }}</th></tr></thead>
            <tbody>
              @for (p of o.plans; track p.planId) {
                @if (p.planId || p.organizations) {
                  <tr>
                    <td>@if (p.planId) { <a [routerLink]="['/admin/organizations']" [queryParams]="{ planId: p.planId }">{{ p.name }}</a> } @else { <a [routerLink]="['/admin/organizations']" [queryParams]="{ planId: 'none' }">{{ t('admin.noPlan') }}</a> }</td>
                    <td class="num">{{ i18n.number(p.organizations) }}</td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>

        <div class="card stack">
          <h2>{{ t('admin.ov.subs') }}</h2>
          <table>
            <caption class="sr-only">{{ t('admin.ov.subs') }}</caption>
            <thead><tr><th scope="col">{{ t('admin.col.billing') }}</th><th scope="col" class="num">{{ t('admin.ov.orgsCount') }}</th></tr></thead>
            <tbody>
              @for (s of subRows(); track s.key) {
                <tr>
                  <td><st-badge [tone]="tone(s.key)">{{ t('admin.billing.' + s.key) }}</st-badge></td>
                  <td class="num" [attr.data-test]="'sub-' + s.key">@if (s.key === 'none') { {{ i18n.number(s.n) }} } @else { <a [routerLink]="['/admin/organizations']" [queryParams]="{ billingStatus: s.key }">{{ i18n.number(s.n) }}</a> }</td>
                </tr>
              }
            </tbody>
          </table>
          @if (o.subscriptions.other) { <p class="muted small">{{ t('admin.ov.otherSubs', { n: o.subscriptions.other }) }}</p> }
        </div>
      </section>

      <section class="card stack">
        <h2>{{ t('admin.ov.journal') }}</h2>
        <st-admin-journal [items]="journal()" [more]="true" (older)="more($event)" />
      </section>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    .head-row { display: flex; justify-content: flex-end; }
    /* 14rem: the three summary cards fit on one row from about 720px of content, no orphan third card */
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--sp-4); } .grid.two { grid-template-columns: repeat(auto-fit, minmax(min(100%, 20rem), 1fr)); }
    .big { font-size: var(--fs-28); line-height: var(--lh-28); letter-spacing: var(--track-28); font-weight: 650; margin: 0; }
    .kv { display: grid; grid-template-columns: 1fr auto; gap: var(--sp-2) var(--sp-5); margin: 0; } .kv dd { margin: 0; text-align: right; } .kv dt { color: var(--text-2); }
    .money { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-1); }
    /* a gap, not a space: Angular drops the space between the amount and the count */
    .money li { display: flex; flex-wrap: wrap; align-items: baseline; gap: var(--sp-2); } p { margin: 0; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-15); }
    th { text-align: left; font-size: var(--fs-13); font-weight: 500; color: var(--text-2); padding: var(--sp-2) 0; border-bottom: 1px solid var(--border); } th.num, td.num { text-align: right; }
    td { padding: var(--sp-2) 0; border-bottom: 1px solid var(--border); } tr:last-child td { border-bottom: 0; }
    .warn { color: var(--warning); }
  `,
})
export class AdminOverviewPage {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);
  protected readonly data = signal<AdminOverview | null>(null);
  protected readonly error = signal('');
  protected readonly refreshing = signal(false);
  /** The 10 latest entries from the overview, then older ones loaded on demand. */
  protected readonly journal = signal<AdminJournalEntry[]>([]);
  protected readonly tone = subscriptionTone;
  protected readonly subRows = computed(() => {
    const s = this.data()?.subscriptions;
    return s ? (['active', 'trialing', 'past_due', 'canceled', 'none'] as const).map((key) => ({ key, n: s[key] })) : [];
  });

  constructor() { void this.load(); }

  protected money(currency: string, cents: number) { return formatMoney(this.i18n.lang(), currency, cents); }
  protected bytes(n: number) { return formatBytes(this.i18n.lang(), n); }
  protected more(older: AdminJournalEntry[]) { this.journal.update((l) => [...l, ...older]); }

  /** A failed refresh keeps the figures already shown: they are old, not wrong. */
  protected async load() {
    this.refreshing.set(true);
    try {
      const o = await firstValueFrom(this.api.overview());
      this.data.set(o); this.journal.set(o.audit); this.error.set('');
    } catch (e) {
      const msg = errorText(this.t, e, 'admin.err.load');
      if (this.data()) this.toasts.show(msg, 'error'); else this.error.set(msg);
    } finally { this.refreshing.set(false); }
  }
}
