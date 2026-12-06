import { TestBed } from '@angular/core/testing';
import { ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { of, throwError } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { Entitlements } from './entitlements';
import { Billing, BillingCatalog, OrganizationApi } from './organization.api';
import { OrganizationBilling, billingTone } from './organization-billing';

const catalog: BillingCatalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'], free: { projects: 1 },
  project: { prices: { eur: { unitAmount: 900, interval: 'month' } }, limitsPerProject: {} },
  modules: [
    { key: 'ai_replay', name: 'Résumés IA', description: 'desc', prices: { eur: { unitAmount: 2900 }, usd: { unitAmount: 3200 } } },
    { key: 'sso', name: 'SSO', description: 'desc', prices: { eur: { unitAmount: 4900 } } },
  ],
};
const base: Billing = {
  enabled: true, status: 'none', plan: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, hasCustomer: false, plans: [],
  paidProjects: 0, modules: [], currency: 'eur', usage: { events: 900, replay_sessions: 10, replay_bytes: 2 * 1024 ** 3 }, limits: { events_per_month: 1000, replay_bytes_per_month: 4 * 1024 ** 3 },
};

interface Api { billing: ReturnType<typeof vi.fn>; billingCatalog: ReturnType<typeof vi.fn>; checkout: ReturnType<typeof vi.fn>; updateSubscription: ReturnType<typeof vi.fn>; billingPortal: ReturnType<typeof vi.fn> }

/** Plain promises are not tracked by whenStable: let them run, then paint. */
async function settle(f: ComponentFixture<OrganizationBilling>) {
  for (let i = 0; i < 3; i++) { f.detectChanges(); await new Promise((r) => setTimeout(r, 0)); }
  f.detectChanges();
}

async function render(b: Partial<Billing> = {}, owner = true, api: Partial<Api> = {}) {
  const stub: Api = {
    billing: vi.fn(() => of({ ...base, ...b })), billingCatalog: vi.fn(() => of(catalog)),
    checkout: vi.fn(() => of({ url: 'https://stripe.test/checkout' })), updateSubscription: vi.fn(() => of({})), billingPortal: vi.fn(() => of({ url: 'https://stripe.test/portal' })),
    ...api,
  };
  TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: OrganizationApi, useValue: stub }, { provide: Entitlements, useValue: { refresh: vi.fn() } }] });
  const f = TestBed.createComponent(OrganizationBilling);
  f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('owner', owner);
  const go = vi.spyOn(f.componentInstance as unknown as { go: (u: string) => void }, 'go').mockImplementation(() => undefined);
  await settle(f);
  return { f, el: f.nativeElement as HTMLElement, stub, go };
}

const text = (el: HTMLElement) => el.textContent!.replace(/\s+/g, ' ');
const submitButton = (el: HTMLElement) => [...el.querySelectorAll('button')].find((b) => /Subscribe|Change subscription|Souscrire|Modifier/.test(b.textContent!))!;
async function click(f: ComponentFixture<OrganizationBilling>, b: HTMLElement) { b.click(); await settle(f); }
const plus = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.stepper button:last-child')!;

describe('OrganizationBilling', () => {
  it('says billing is off on a self-hosted instance (no subscription card)', async () => {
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

  it('0 paid project and no module: the total is 0 and Subscribe is disabled', async () => {
    const { el } = await render();
    expect(el.querySelector('[data-test="total"]')!.textContent).toMatch(/0/);
    expect(submitButton(el).disabled).toBe(true);
  });

  it('updates the total live from projects and modules, formatted by Intl (no hard-coded currency)', async () => {
    const { f, el } = await render();
    await click(f, plus(el)); await click(f, plus(el));
    expect(el.querySelector('[data-test="total"]')!.textContent).toMatch(/18/);
    el.querySelectorAll<HTMLButtonElement>('st-toggle button')[0].click(); f.detectChanges();
    expect(el.querySelector('[data-test="total"]')!.textContent).toMatch(/47/); // 18 + 29
    expect(el.querySelector('[data-test="total"]')!.textContent).toMatch(/€|EUR/);
  });

  it('a currency without price for what is selected blocks the purchase and says why', async () => {
    const { f, el } = await render();
    await click(f, plus(el));
    (f.componentInstance as unknown as { setCurrency: (c: string) => void }).setCurrency('usd');
    f.detectChanges();
    expect(el.querySelector('[data-test="total"]')!.textContent).toContain('—');
    expect(submitButton(el).disabled).toBe(true);
    expect(el.querySelector('section [role="alert"]')).not.toBeNull();
  });

  it('typed junk in the project count is corrected', async () => {
    const { f, el } = await render();
    const input = el.querySelector<HTMLInputElement>('.stepper input')!;
    input.value = '-4'; input.dispatchEvent(new Event('change')); f.detectChanges();
    expect(input.value).toBe('0');
    input.value = 'abc'; input.dispatchEvent(new Event('change')); f.detectChanges();
    expect(input.value).toBe('0');
    input.value = '2.9'; input.dispatchEvent(new Event('change')); f.detectChanges();
    expect(input.value).toBe('2');
  });

  it('Subscribe sends the selection to checkout and goes to Stripe; a second click does nothing', async () => {
    const { f, el, stub, go } = await render();
    await click(f, plus(el));
    const b = submitButton(el);
    b.click(); b.click(); await settle(f);
    expect(stub.checkout).toHaveBeenCalledTimes(1);
    expect(stub.checkout).toHaveBeenCalledWith('o1', { currency: 'eur', paidProjects: 1, modules: [] });
    expect(go).toHaveBeenCalledWith('https://stripe.test/checkout');
    expect(submitButton(el).disabled).toBe(true); // stays busy until the page unloads
  });

  it('a failed checkout shows a readable error and the button works again', async () => {
    const { f, el, stub } = await render({}, true, { checkout: vi.fn(() => throwError(() => new Error('500'))) });
    await click(f, plus(el));
    await click(f, submitButton(el));
    expect(stub.checkout).toHaveBeenCalledTimes(1);
    expect(submitButton(el).disabled).toBe(false);
  });

  it('subscribed: changing the selection uses PATCH, shows the portal, and nothing changed means no button', async () => {
    const { f, el, stub } = await render({ status: 'active', hasCustomer: true, paidProjects: 2, modules: ['ai_replay'] });
    expect(submitButton(el).disabled).toBe(true); // same as the server
    expect(text(el)).toMatch(/Manage subscription|Gérer l'abonnement/);
    await click(f, plus(el));
    await click(f, submitButton(el));
    expect(stub.updateSubscription).toHaveBeenCalledWith('o1', { currency: 'eur', paidProjects: 3, modules: ['ai_replay'] });
    expect(stub.checkout).not.toHaveBeenCalled();
  });

  it('opens the portal', async () => {
    const { f, el, go } = await render({ status: 'active', hasCustomer: true, paidProjects: 1 });
    await click(f, [...el.querySelectorAll('button')].find((b) => /Manage|Gérer/.test(b.textContent!))!);
    expect(go).toHaveBeenCalledWith('https://stripe.test/portal');
  });

  it('non-owners see the state but no action and no editable control', async () => {
    const { el } = await render({}, false);
    expect(submitButton(el)).toBeUndefined();
    expect(el.querySelector<HTMLInputElement>('.stepper input')!.disabled).toBe(true);
    expect(el.querySelector<HTMLButtonElement>('st-toggle button')!.disabled).toBe(true);
  });

  it('a load error shows a message with a retry that reloads', async () => {
    const { f, el, stub } = await render({}, true, { billing: vi.fn().mockReturnValueOnce(throwError(() => new Error('500'))).mockReturnValue(of(base)) });
    expect(el.querySelector('[role="alert"]')).not.toBeNull();
    await click(f, el.querySelector<HTMLButtonElement>('[role="alert"] button')!);
    expect(stub.billing).toHaveBeenCalledTimes(2);
    expect(el.querySelector('section')).not.toBeNull();
  });

  it('colours the status', () => {
    expect(billingTone('active')).toBe('success');
    expect(billingTone('past_due')).toBe('danger');
    expect(billingTone('canceled')).toBe('neutral');
  });
});
