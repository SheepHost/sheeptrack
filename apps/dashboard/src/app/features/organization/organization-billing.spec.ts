import { TestBed } from '@angular/core/testing';
import { ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Toasts } from '../../ui';
import { Entitlements } from './entitlements';
import { Billing, BillingCatalog, CatalogPlan, OrganizationApi } from './organization.api';
import { OrganizationBilling, WEBHOOK_TRIES, WEBHOOK_WAIT_MS, billingTone } from './organization-billing';

const catalog: BillingCatalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'],
  plans: [
    { key: 'free', name: 'Free', prices: {}, limits: { events_per_month: 50_000, replay_sessions_per_month: 100, replay_bytes_per_month: 500 * 1024 ** 2 }, modules: [], projects: 1 },
    { key: 'premium', name: 'Premium', prices: { eur: { unitAmount: 1999, interval: 'month' }, usd: { unitAmount: 2199, interval: 'month' } }, limits: { events_per_month: 1_000_000, replay_sessions_per_month: 2000, replay_bytes_per_month: 20 * 1024 ** 3 }, modules: ['extended_replay', 's3_export', 'ai_replay'], upcoming: ['alerts'], projects: null },
    { key: 'enterprise', name: 'Enterprise', prices: { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 } }, limits: { events_per_month: 5_000_000 }, modules: ['extended_replay', 's3_export', 'ai_replay', 'sso', 'audit_log_advanced'], upcoming: ['alerts', 'scim'], projects: null },
  ],
};
const base: Billing = {
  enabled: true, status: 'none', plan: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, hasCustomer: false, plans: [],
  billingPlan: 'free', seats: null, members: 1, invitations: 0, minSeats: 3, modules: [], currency: 'eur', pendingChange: null,
  usage: { events: 900, replay_sessions: 10, replay_bytes: 2 * 1024 ** 3 }, limits: { events_per_month: 1000, replay_bytes_per_month: 4 * 1024 ** 3 },
};

interface Api { billing: ReturnType<typeof vi.fn>; billingCatalog: ReturnType<typeof vi.fn>; checkout: ReturnType<typeof vi.fn>; updateSubscription: ReturnType<typeof vi.fn>; billingPortal: ReturnType<typeof vi.fn> }

/** Plain promises are not tracked by whenStable: let them run, then paint. */
async function settle(f: ComponentFixture<OrganizationBilling>) {
  // The dictionary loads through an async import: on a slow runner a fixed number of ticks is not enough,
  // so keep going (bounded) while a raw i18n key such as "org.billing.currentPlan" is still on screen.
  const rawKey = /\borg\.[a-z]+\.[A-Za-z]+/;
  for (let i = 0; i < 200; i++) {
    f.detectChanges();
    await new Promise((r) => setTimeout(r, i < 3 ? 0 : 10));
    if (i >= 2 && !rawKey.test((f.nativeElement as HTMLElement).textContent ?? '')) break;
  }
  f.detectChanges();
}

async function render(b: Partial<Billing> = {}, owner = true, api: Partial<Api> = {}) {
  const stub: Api = {
    billing: vi.fn(() => of({ ...base, ...b })), billingCatalog: vi.fn(() => of(catalog)),
    checkout: vi.fn(() => of({ url: 'https://stripe.test/checkout' })), updateSubscription: vi.fn(() => of({})), billingPortal: vi.fn(() => of({ url: 'https://stripe.test/portal' })),
    ...api,
  };
  TestBed.resetTestingModule(); // a test may render twice
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: OrganizationApi, useValue: stub }, { provide: Entitlements, useValue: { refresh: vi.fn() } }] });
  const f = TestBed.createComponent(OrganizationBilling);
  f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('owner', owner);
  const go = vi.spyOn(f.componentInstance as unknown as { go: (u: string) => void }, 'go').mockImplementation(() => undefined);
  await settle(f);
  return { f, el: f.nativeElement as HTMLElement, stub, go };
}

const text = (el: HTMLElement) => el.textContent!.replace(/\s+/g, ' ');
const card = (el: HTMLElement, plan: string) => el.querySelector<HTMLElement>(`[data-test="plan-${plan}"]`)!;
const choose = (el: HTMLElement, plan: string) => el.querySelector<HTMLButtonElement>(`[data-test="choose-${plan}"]`)!;
const seatsInput = (el: HTMLElement) => el.querySelector<HTMLInputElement>('[data-test="seats"]')!;
async function click(f: ComponentFixture<OrganizationBilling>, b: HTMLElement) { b.click(); await settle(f); }
/** A change that is invoiced at once asks first: press the confirmation button of the sheet. */
async function confirmCharge(f: ComponentFixture<OrganizationBilling>, el: HTMLElement) {
  const ok = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => /Change and pay now|Changer et payer/.test(b.textContent ?? ''));
  expect(ok).toBeDefined();
  await click(f, ok!);
}
async function typeSeats(f: ComponentFixture<OrganizationBilling>, el: HTMLElement, v: string) {
  const i = seatsInput(el); i.value = v; i.dispatchEvent(new Event('change')); await settle(f);
}

describe('OrganizationBilling', () => {
  it('says billing is off on a self-hosted instance (no plan cards)', async () => {
    const { el } = await render({ enabled: false });
    expect(el.querySelector('section')).toBeNull();
    expect(el.querySelector('[data-test="billing-off"]')).not.toBeNull();
  });

  it('shows the month usage as bars, only for limited counters', async () => {
    const { el } = await render();
    const bars = el.querySelectorAll('[role="progressbar"]');
    expect(bars).toHaveLength(2); // events and storage have a limit, replay sessions do not
    expect(bars[0].getAttribute('aria-valuenow')).toBe('90');
    expect(bars[0].getAttribute('data-tone')).toBe('warn');
    expect(text(el)).toMatch(/No limit|Sans limite/);
  });

  it('shows the three plans with their prices, what they include, and the current one marked', async () => {
    const { el } = await render();
    expect(el.querySelectorAll('[data-test^="plan-"]')).toHaveLength(3);
    expect(el.querySelector('[data-test="current-plan"]')!.textContent).toMatch(/Free|Gratuit/);
    expect(card(el, 'free').textContent).toMatch(/Current plan|Plan actuel/);
    expect(card(el, 'premium').textContent).not.toMatch(/Current plan|Plan actuel/);
    expect(el.querySelector('[data-test="price-premium"]')!.textContent).toMatch(/19[.,]99/);
    expect(el.querySelector('[data-test="price-premium"]')!.textContent).toMatch(/€|EUR/);
    expect(el.querySelector('[data-test="price-enterprise"]')!.textContent).toMatch(/14[.,]99/);
    expect(text(card(el, 'premium'))).toMatch(/Unlimited projects|Projets illimités/);
    expect(text(card(el, 'free'))).toMatch(/1 project|1 projet/);
    expect(text(card(el, 'premium'))).toMatch(/1[,\s\u202f\u00a0]?000[,\s\u202f\u00a0]?000/);
    expect(text(card(el, 'premium'))).toMatch(/[^0-9]20 (GB|Go)/);
    expect(text(card(el, 'free'))).toMatch(/500 (MB|Mo)/);
    expect(card(el, 'premium').querySelector('[data-test="upcoming-alerts"]')?.textContent).toMatch(/(Alerts|Alertes).*(coming soon|bientôt)/);
    expect(card(el, 'enterprise').querySelector('[data-test="upcoming-alerts"]')).toBeNull(); // already listed by Premium
    expect(card(el, 'premium').querySelector('[data-test="upcoming-ai_replay"]')).toBeNull(); // shipped: a plain module line
    expect(text(card(el, 'premium'))).toMatch(/AI summaries|Résumés IA/);
    expect(card(el, 'enterprise').querySelector('[data-test="upcoming-scim"]')?.textContent).toMatch(/SCIM.*(coming soon|bientôt)/);
    expect(text(card(el, 'premium'))).toMatch(/Extended replay|Replays longue durée/);
    expect(el.querySelector('[data-test="planned-modules"]')?.textContent).toMatch(/(Alerts|Alertes).*SCIM/);
    expect(el.querySelector('[data-test="planned-modules"]')?.textContent).not.toMatch(/AI summaries|Résumés IA/);
    expect(text(card(el, 'enterprise'))).toMatch(/Everything in Premium|Tout Premium/);
    expect(text(card(el, 'enterprise'))).toMatch(/SSO/);
    expect(card(el, 'free').querySelector('button')).toBeNull(); // nothing to buy on the free plan
  });

  it('Enterprise: the seat selector starts at 3 (or the members), the total follows it, junk is corrected', async () => {
    const { f, el } = await render({ members: 2 });
    expect(seatsInput(el).value).toBe('3');
    expect(el.querySelector('[data-test="total"]')!.textContent).toMatch(/44[.,]97/); // 3 x 14.99
    await click(f, el.querySelectorAll<HTMLButtonElement>('[data-test="plan-enterprise"] .stepper button')[1]);
    expect(seatsInput(el).value).toBe('4');
    expect(el.querySelector('[data-test="total"]')!.textContent).toMatch(/59[.,]96/);
    for (const [typed, shown] of [['1', '3'], ['-4', '3'], ['abc', '3'], ['', '3'], ['6.9', '6'], ['0', '3']]) {
      await typeSeats(f, el, typed);
      expect(seatsInput(el).value, `typed "${typed}"`).toBe(shown);
    }
    expect(el.querySelectorAll<HTMLButtonElement>('[data-test="plan-enterprise"] .stepper button')[0].disabled).toBe(true); // "−" stops at the floor
  });

  it('the seat floor is the members when they are more than 3, and says so', async () => {
    const { f, el } = await render({ members: 7, invitations: 2 });
    expect(seatsInput(el).value).toBe('7');
    await typeSeats(f, el, '5');
    expect(seatsInput(el).value).toBe('7');
    expect(text(card(el, 'enterprise'))).toMatch(/Members: 7, pending invitations: 2|Membres : 7, invitations en attente : 2/);
  });

  it('subscribing to Premium sends plan and currency, goes to Stripe, and a second click does nothing', async () => {
    const { f, el, stub, go } = await render();
    const b = choose(el, 'premium');
    b.click(); b.click(); await settle(f);
    expect(stub.checkout).toHaveBeenCalledTimes(1);
    expect(stub.checkout).toHaveBeenCalledWith('o1', { plan: 'premium', currency: 'eur' });
    expect(go).toHaveBeenCalledWith('https://stripe.test/checkout');
    expect(choose(el, 'premium').disabled).toBe(true); // stays busy until the page unloads
    expect(choose(el, 'enterprise').disabled).toBe(true);
    expect(stub.updateSubscription).not.toHaveBeenCalled();
  });

  it('subscribing to Enterprise sends the seats', async () => {
    const { f, el, stub } = await render({ members: 4 });
    await typeSeats(f, el, '9');
    await click(f, choose(el, 'enterprise'));
    expect(stub.checkout).toHaveBeenCalledWith('o1', { plan: 'enterprise', currency: 'eur', seats: 9 });
  });

  it('a currency without price for a plan blocks that plan and says why; the others stay usable', async () => {
    const { f, el } = await render();
    (f.componentInstance as unknown as { currency: { set: (c: string) => void } }).currency.set('usd');
    f.detectChanges();
    expect(choose(el, 'premium').disabled).toBe(false);
    expect(choose(el, 'enterprise').disabled).toBe(true);
    expect(el.querySelector('[data-test="total"]')!.textContent).toContain('—');
    expect(card(el, 'enterprise').querySelector('[role="alert"]')).not.toBeNull();
    expect(card(el, 'premium').querySelector('[role="alert"]')).toBeNull();
  });

  it('a failed checkout shows a readable error and the button works again', async () => {
    const { f, el, stub } = await render({}, true, { checkout: vi.fn(() => throwError(() => new Error('500'))) });
    await click(f, choose(el, 'premium'));
    expect(stub.checkout).toHaveBeenCalledTimes(1);
    expect(choose(el, 'premium').disabled).toBe(false);
  });

  it('a refusal the server names is shown in the language of the page, not in the words of the API', async () => {
    const err = { status: 409, error: { error: 'seats_below_members', members: 4, message: 'API words' } };
    const { f, el } = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true }, true, { updateSubscription: vi.fn(() => throwError(() => err)) });
    const toast = vi.spyOn(TestBed.inject(Toasts), 'show');
    await click(f, choose(el, 'enterprise')); await confirmCharge(f, el);
    expect(toast.mock.calls[0][0]).toMatch(/4 (members|membres)/);
  });

  it('a refusal without a known code is shown as the server says it', async () => {
    const err = { status: 409, error: { message: 'This organization has 4 members: it needs at least 4 seats' } };
    const { f, el } = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true }, true, { updateSubscription: vi.fn(() => throwError(() => err)) });
    const toast = vi.spyOn(TestBed.inject(Toasts), 'show');
    await click(f, choose(el, 'enterprise')); await confirmCharge(f, el);
    expect(toast).toHaveBeenCalledWith('This organization has 4 members: it needs at least 4 seats', 'error');
    expect(choose(el, 'enterprise').disabled).toBe(false);
  });

  it('Premium subscribed: the card is current and disabled, Enterprise is an upgrade through PATCH (no Stripe page)', async () => {
    const { f, el, stub, go } = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true, modules: ['extended_replay', 's3_export'] });
    expect(choose(el, 'premium').disabled).toBe(true);
    expect(text(choose(el, 'premium'))).toMatch(/Current plan|Plan actuel/);
    expect(text(choose(el, 'enterprise'))).toMatch(/Upgrade to Enterprise|Passer à Entreprise/);
    await click(f, choose(el, 'enterprise'));
    expect(stub.updateSubscription).not.toHaveBeenCalled(); // billed at once: nothing is sent before the owner confirms
    expect(text(el)).toMatch(/invoiced at once|facturée immédiatement/);
    await confirmCharge(f, el);
    expect(stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'enterprise', currency: 'eur', seats: 3 });
    expect(stub.checkout).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(stub.billing.mock.calls.length).toBeGreaterThan(1); // reloaded after the change
  });

  it('Enterprise subscribed: changing the seats is a PATCH, nothing changed means no action; Premium is a downgrade with its note', async () => {
    const { f, el, stub } = await render({ status: 'active', billingPlan: 'enterprise', seats: 5, members: 2, hasCustomer: true });
    expect(seatsInput(el).value).toBe('5');
    expect(choose(el, 'enterprise').disabled).toBe(true); // same seats
    expect(text(el.querySelector('[data-test="current-plan"]')!)).toMatch(/5 paid seats|5 sièges payés/);
    expect(text(card(el, 'premium'))).toMatch(/end of the period already paid|fin de la période déjà payée/);
    await typeSeats(f, el, '8');
    expect(choose(el, 'enterprise').disabled).toBe(false);
    expect(text(choose(el, 'enterprise'))).toMatch(/Change seats|Modifier les sièges/);
    await click(f, choose(el, 'enterprise'));
    expect(stub.updateSubscription).not.toHaveBeenCalled();
    await confirmCharge(f, el);
    expect(stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'enterprise', currency: 'eur', seats: 8 });
    await click(f, choose(el, 'premium'));
    expect(stub.updateSubscription).toHaveBeenLastCalledWith('o1', { plan: 'premium', currency: 'eur' });
  });

  it('fewer seats and a downgrade are not invoiced at once: no confirmation, sent straight away', async () => {
    const { f, el, stub } = await render({ status: 'active', billingPlan: 'enterprise', seats: 8, members: 2, hasCustomer: true });
    await typeSeats(f, el, '5');
    await click(f, choose(el, 'enterprise'));
    expect(stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'enterprise', currency: 'eur', seats: 5 });
  });

  it('cancelling the confirmation sends nothing', async () => {
    const { f, el, stub } = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true });
    await click(f, choose(el, 'enterprise'));
    const cancel = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => /^\s*(Cancel|Annuler)\s*$/.test(b.textContent ?? ''));
    await click(f, cancel!);
    expect(stub.updateSubscription).not.toHaveBeenCalled();
  });

  it('the currency is fixed once subscribed (no selector), and chosen before', async () => {
    const paid = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true });
    expect(paid.el.querySelector('[data-test="currency-fixed"]')?.textContent).toContain('EUR');
    const free = await render({});
    expect(free.el.querySelector('[data-test="currency-fixed"]')).toBeNull();
  });

  it('seats cannot go under the members even when the subscription has fewer paid seats', async () => {
    const { f, el } = await render({ status: 'active', billingPlan: 'enterprise', seats: 3, members: 6, hasCustomer: true });
    expect(seatsInput(el).value).toBe('6');
    await typeSeats(f, el, '4');
    expect(seatsInput(el).value).toBe('6');
  });

  it('a scheduled decrease is announced with its date', async () => {
    const { el } = await render({ status: 'active', billingPlan: 'enterprise', seats: 5, hasCustomer: true, pendingChange: { plan: 'premium', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } });
    expect(el.querySelector('[data-test="pending"]')!.textContent).toMatch(/Premium/);
    const seatsOnly = await render({ status: 'active', billingPlan: 'enterprise', seats: 8, hasCustomer: true, pendingChange: { plan: 'enterprise', seats: 4, effectiveAt: '2027-01-01T00:00:00Z' } });
    expect(seatsOnly.el.querySelector('[data-test="pending"]')!.textContent).toMatch(/4 (seats|sièges)/);
  });

  it('past_due keeps the plan current and warns; a subscription ending at the period end can be resumed', async () => {
    const late = await render({ status: 'past_due', billingPlan: 'premium', hasCustomer: true });
    expect(late.el.querySelector('[role="alert"]')).not.toBeNull();
    expect(card(late.el, 'premium').textContent).toMatch(/Current plan|Plan actuel/);
    const { f, el, stub } = await render({ status: 'active', billingPlan: 'enterprise', seats: 5, cancelAtPeriodEnd: true, currentPeriodEnd: '2027-01-01T00:00:00Z', hasCustomer: true });
    expect(text(el)).toMatch(/ends on|prend fin le/);
    await click(f, el.querySelector<HTMLButtonElement>('[data-test="resume"]')!);
    expect(stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'enterprise', currency: 'eur', seats: 5 });
    const none = await render({ status: 'active', billingPlan: 'premium', cancelAtPeriodEnd: false, hasCustomer: true });
    expect(none.el.querySelector('[data-test="resume"]')).toBeNull();
  });

  it('a cancelled subscription is back on the free plan with every sold plan available', async () => {
    const { el } = await render({ status: 'canceled', billingPlan: 'premium', hasCustomer: true });
    expect(el.querySelector('[data-test="current-plan"]')!.textContent).toMatch(/Free|Gratuit/);
    expect(text(choose(el, 'premium'))).toMatch(/Choose Premium|Choisir Premium/);
    expect(choose(el, 'premium').disabled).toBe(false);
  });

  it('opens the portal', async () => {
    const { f, el, go } = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true });
    await click(f, [...el.querySelectorAll('button')].find((b) => /Manage|Gérer/.test(b.textContent!))!);
    expect(go).toHaveBeenCalledWith('https://stripe.test/portal');
  });

  it('non-owners see the plans and the state but no action and no editable control', async () => {
    const { el } = await render({}, false);
    expect(choose(el, 'premium')).toBeNull();
    expect(choose(el, 'enterprise')).toBeNull();
    expect(seatsInput(el).disabled).toBe(true);
    expect(el.querySelectorAll('[data-test^="plan-"]')).toHaveLength(3);
  });

  it('an older server (no plan fields) is read as the free plan', async () => {
    const { el } = await render({ billingPlan: undefined, seats: undefined, members: undefined, invitations: undefined, minSeats: undefined });
    expect(seatsInput(el).value).toBe('3');
    expect(el.querySelector('[data-test="current-plan"]')!.textContent).toMatch(/Free|Gratuit/);
  });

  it('a load error shows a message with a retry that reloads', async () => {
    const { f, el, stub } = await render({}, true, { billing: vi.fn().mockReturnValueOnce(throwError(() => new Error('500'))).mockReturnValue(of(base)) });
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    await click(f, el.querySelector<HTMLButtonElement>('[role="alert"] button')!);
    expect(stub.billing).toHaveBeenCalledTimes(2);
    expect(el.querySelector('section')).not.toBeNull();
  });

  it('back from Checkout: keeps looking until the webhook has made the plan paid, then stops', async () => {
    const { f, el, stub } = await render();
    const c = f.componentInstance as unknown as { awaitWebhook(n: number): void };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stub.billing.mockClear();
      c.awaitWebhook(WEBHOOK_TRIES);
      await vi.advanceTimersByTimeAsync(4 * WEBHOOK_WAIT_MS);
      expect(stub.billing).toHaveBeenCalledTimes(4); // a single look used to miss a late webhook
      stub.billing.mockImplementation(() => of({ ...base, status: 'active', billingPlan: 'premium' }));
      await vi.advanceTimersByTimeAsync(WEBHOOK_WAIT_MS);
      stub.billing.mockClear();
      await vi.advanceTimersByTimeAsync(20 * WEBHOOK_WAIT_MS);
      expect(stub.billing).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
    await settle(f);
    expect(card(el, 'premium').textContent).toMatch(/Current plan|Plan actuel/);
  });

  it('back from Checkout: gives up after half a minute, and when the page is left', async () => {
    const { f, stub } = await render();
    const c = f.componentInstance as unknown as { awaitWebhook(n: number): void };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      stub.billing.mockClear();
      c.awaitWebhook(WEBHOOK_TRIES);
      await vi.advanceTimersByTimeAsync(30 * WEBHOOK_WAIT_MS);
      expect(stub.billing).toHaveBeenCalledTimes(WEBHOOK_TRIES);
      c.awaitWebhook(WEBHOOK_TRIES); f.destroy();
      await vi.advanceTimersByTimeAsync(5 * WEBHOOK_WAIT_MS);
      expect(stub.billing).toHaveBeenCalledTimes(WEBHOOK_TRIES);
    } finally { vi.useRealTimers(); }
  });

  describe('with Starter on sale', () => {
    const starter = (prices: CatalogPlan['prices'] = { eur: { unitAmount: 899, interval: 'month' } }): CatalogPlan =>
      ({ key: 'starter', name: 'Starter', prices, limits: { events_per_month: 250_000, replay_sessions_per_month: 500, replay_bytes_per_month: 5 * 1024 ** 3 }, modules: [], projects: 5 });
    const four = { billingCatalog: vi.fn(() => of({ ...catalog, plans: [catalog.plans[0], starter(), ...catalog.plans.slice(1)] })) };
    const usage = (projects: number) => ({ ...base.usage, projects });

    it('shows four plans in order; Starter has its price, 5 projects and no module', async () => {
      const { f, el, stub } = await render({}, true, four);
      expect([...el.querySelectorAll('article')].map((a) => a.getAttribute('data-test'))).toEqual(['plan-free', 'plan-starter', 'plan-premium', 'plan-enterprise']);
      expect(text(card(el, 'starter'))).toMatch(/8[.,]99/);
      expect(text(card(el, 'starter'))).toMatch(/5 (projects|projets)/);
      expect(text(card(el, 'starter'))).toMatch(/No premium module|Aucun module premium/);
      expect(text(card(el, 'free'))).toMatch(/1 (project|projet)(?!s)/);
      expect(text(card(el, 'premium'))).toMatch(/Extended replay|Replays longue durée/);
      await click(f, choose(el, 'starter'));
      expect(stub.checkout).toHaveBeenCalledWith('o1', { plan: 'starter', currency: 'eur' });
    });

    it('Starter to Premium asks before charging; Premium to Starter waits for the period end and says what happens to the projects', async () => {
      const up = await render({ status: 'active', billingPlan: 'starter', hasCustomer: true, projectLimit: 5, usage: usage(5) }, true, four);
      expect(up.el.querySelector('[data-test="projects-over"]')).toBeNull(); // 5 of 5 is fine
      await click(up.f, choose(up.el, 'premium'));
      expect(up.stub.updateSubscription).not.toHaveBeenCalled();
      await confirmCharge(up.f, up.el);
      expect(up.stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'premium', currency: 'eur' });
      const down = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true, projectLimit: null, usage: usage(6) }, true, four);
      expect(text(down.el.querySelector('[data-test="projects-note-starter"]')!)).toMatch(/6 (projects|projets).*5/);
      expect(down.el.querySelector('[data-test="projects-note-enterprise"]')).toBeNull();
      await click(down.f, choose(down.el, 'starter'));
      expect(down.stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'starter', currency: 'eur' });
    });

    it('a planned move to Starter: its card says so and Premium can be kept', async () => {
      const { f, el, stub } = await render({ status: 'active', billingPlan: 'premium', hasCustomer: true, pendingChange: { plan: 'starter', seats: null, effectiveAt: '2027-01-01T00:00:00Z' } }, true, four);
      expect(text(choose(el, 'starter'))).toMatch(/Planned|Prévu/);
      expect(choose(el, 'starter').disabled).toBe(true);
      expect(text(el.querySelector('[data-test="pending"]')!)).toMatch(/Starter/);
      await click(f, choose(el, 'premium'));
      expect(stub.updateSubscription).toHaveBeenCalledWith('o1', { plan: 'premium', currency: 'eur' });
    });

    it('more projects than the plan includes: says they all keep working', async () => {
      const { el } = await render({ status: 'active', billingPlan: 'starter', hasCustomer: true, projectLimit: 5, usage: usage(6) }, true, four);
      expect(text(el.querySelector('[data-test="projects-over"]')!)).toMatch(/6.*5.*(keep working|continuent)/);
    });

    it('a subscriber whose plan was taken off sale still sees its card, without a new-price warning', async () => {
      const { el } = await render({ status: 'active', billingPlan: 'starter', hasCustomer: true, projectLimit: 5, usage: usage(2), unlistedPlans: [starter({})] });
      expect(card(el, 'starter')).not.toBeNull();
      expect(text(card(el, 'starter'))).toMatch(/Your current price|Votre prix actuel/);
      expect(card(el, 'starter').querySelector('[role="alert"]')).toBeNull();
      expect(choose(el, 'starter').disabled).toBe(true);
    });
  });

  it('colours the status', () => {
    expect(billingTone('active')).toBe('success');
    expect(billingTone('past_due')).toBe('danger');
    expect(billingTone('canceled')).toBe('neutral');
  });
});
