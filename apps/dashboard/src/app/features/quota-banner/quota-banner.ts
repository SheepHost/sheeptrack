import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { TriangleAlert } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { store } from '../../core/storage';
import { Workspace } from '../../core/workspace';
import { Icon } from '../../ui/icon';
import { Billing, OrganizationApi } from '../organization/organization.api';
import { bannerAlerts, bannerKey, BannerLine } from './quota-banner.logic';

const DISMISSED = 'st.quotaBanner.dismissed';
const REFRESH_MS = 300_000;

/**
 * A monthly quota of the current organization is at 80 % or more (`alerts` of GET /organizations/:id/billing, the rule of the quota
 * e-mails). Amber at 80 %, the red alert banner at 100 %. Hidden per viewer until the state changes (another quota, or 80 % to 100 %).
 * Read again on an organization switch and every 5 minutes; a failure hides it.
 */
@Component({
  selector: 'st-quota-banner',
  imports: [RouterLink, Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (top(); as a) {
      <div class="quota" role="status" [class.full]="a.level === 100 && !data()?.billing?.credits?.usable" data-test="quota-banner">
        <st-icon class="ic" [icon]="icons.alert" [size]="16" />
        <span class="msg">
          <strong class="num">{{ title(a) }}</strong>
          <span class="cause">{{ cause(a) }}@if (others().length) { {{ ' ' + t('quota.banner.others', { list: othersText() }) }} }</span>
        </span>
        <!-- Without self-serve billing (no Stripe) the Plan tab has nothing to offer: the Usage tab shows the quotas. -->
        <a class="see" routerLink="/organization" [queryParams]="{ tab: billingOn() ? 'plan' : 'usage' }">{{ t(billingOn() ? 'quota.banner.see' : 'quota.banner.usage') }}</a>
        <button type="button" class="x" (click)="dismiss()" [attr.aria-label]="t('quota.banner.dismiss')" [title]="t('quota.banner.dismiss')">×</button>
      </div>
    }
  `,
  styles: `
    :host { display: block; padding-inline: var(--sp-5); } /* same edges as the content of .page (styles.scss) */
    .quota { display: flex; align-items: center; gap: var(--sp-3); max-width: calc(1120px - 2 * var(--sp-5)); margin: var(--sp-2) auto 0; padding: 9px 9px 9px var(--sp-4); border-radius: 20px;
      background: var(--surface-2); animation: st-rise-in var(--dur-standard) var(--ease); }
    .quota .ic { flex: none; color: var(--warning); }
    .quota strong { font-weight: 650; color: var(--warning); }
    .quota.full { background: var(--danger-tint); }
    .quota.full .ic { color: var(--danger); } .quota.full strong { color: var(--danger-text); }
    .msg { display: flex; flex-direction: column; min-width: 0; flex: 1 1 auto; }
    .cause { font-size: var(--fs-13); line-height: var(--lh-13); color: var(--text-2); }
    .see { display: inline-flex; align-items: center; flex: none; min-height: var(--hit); padding: 0 13px; border-radius: var(--r-pill); background: var(--bg); color: var(--text);
      font-size: var(--fs-13); font-weight: 600; white-space: nowrap; text-decoration: none; transition: background-color var(--dur-instant) var(--ease); }
    .see:hover { background: var(--surface); }
    .x { flex: none; width: var(--hit); height: var(--hit); border: 0; border-radius: var(--r-pill); background: transparent; color: var(--text-2); font-size: 1.1rem; cursor: pointer; }
    .x:hover { background: var(--hover); }
    @media (pointer: coarse) { .see, .x { min-height: 44px; min-width: 44px; } }
    @media (max-width: 720px) { :host { padding-inline: var(--sp-4); } .quota { flex-wrap: wrap; } .msg { flex-basis: calc(100% - 3rem); } }
  `,
})
export class QuotaBanner {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(OrganizationApi);
  private readonly ws = inject(Workspace);
  protected readonly icons = { alert: TriangleAlert };
  private readonly data = signal<{ org: string; billing: Billing } | null>(null);
  private readonly dismissed = signal(store.get(DISMISSED) ?? '');

  private readonly lines = computed<BannerLine[]>(() => { const d = this.data(); return d && d.org === this.ws.org()?.id ? bannerAlerts(d.billing) : []; });
  private readonly key = computed(() => { const d = this.data(); return d ? bannerKey(d.org, d.billing.period ?? '', this.lines()) : ''; });
  protected readonly top = computed(() => (this.lines().length && this.key() !== this.dismissed() ? this.lines()[0] : null));
  protected readonly billingOn = computed(() => !!this.data()?.billing.enabled);
  protected readonly others = computed(() => this.lines().slice(1));
  protected readonly othersText = computed(() => this.others().map((l) => this.t('quota.banner.otherItem', { metric: this.t('quota.metric.' + l.metric), pct: this.i18n.number(l.pct) })).join(', '));

  constructor() {
    effect(() => { const id = this.ws.org()?.id; untracked(() => { this.data.set(null); if (id) void this.load(id); }); });
    const timer = setInterval(() => { const id = this.ws.org()?.id; if (id) void this.load(id); }, REFRESH_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  private async load(id: string) {
    try {
      const billing = await firstValueFrom(this.api.billing(id));
      if (id === this.ws.org()?.id) this.data.set({ org: id, billing });
    } catch { if (id === this.ws.org()?.id) this.data.set(null); }
  }

  protected title(a: BannerLine) {
    const name = this.t('quota.metric.' + a.metric);
    return a.level === 100 ? this.t('quota.banner.reached', { metric: name }) : this.t('quota.banner.near', { metric: name, pct: this.i18n.number(a.pct) });
  }

  protected cause(a: BannerLine) {
    const d = nextMonth(this.data()?.billing.period);
    // Always the 1st: French writes it "1er".
    const date = this.i18n.lang() === 'fr'
      ? `1er ${new Intl.DateTimeFormat('fr', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d)}`
      : new Intl.DateTimeFormat(this.i18n.lang(), { dateStyle: 'long', timeZone: 'UTC' }).format(d);
    const c = this.data()?.billing.credits;
    // On credits, a quota reached does not stop collection: the extra usage is paid from the balance.
    if (a.level === 100 && c?.usable) return this.t('quota.banner.creditsCause', { n: this.i18n.number(c.balance) });
    if (a.level === 100 && c?.available && !c.enabled) return this.t('quota.banner.reachedCauseCredits', { date });
    return this.t(a.level === 100 ? 'quota.banner.reachedCause' : 'quota.banner.nearCause', { date });
  }

  protected dismiss() { const k = this.key(); this.dismissed.set(k); store.set(DISMISSED, k); }
}

/** First day of the month after YYYY-MM (UTC); the current month when the period is missing. */
function nextMonth(period: string | undefined): Date {
  const m = /^(\d{4})-(\d{2})$/.exec(period ?? '');
  const now = new Date();
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]), 1)) : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

