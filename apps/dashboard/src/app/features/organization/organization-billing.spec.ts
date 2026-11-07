import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Billing } from './organization.api';
import { OrganizationBilling, billingTone } from './organization-billing';

const base: Billing = {
  enabled: true, status: 'none', plan: { id: 'free', name: 'Free' }, currentPeriodEnd: null, cancelAtPeriodEnd: false, hasCustomer: false,
  plans: [{ id: 'pro', name: 'Pro', monthlyPriceCents: 4900, limits: { events_per_month: 1_000_000 } }],
};

async function render(b: Billing, owner = true) {
  TestBed.configureTestingModule({ providers: [provideRouter([]), provideHttpClient(), provideHttpClientTesting()] });
  const f = TestBed.createComponent(OrganizationBilling);
  f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('owner', owner);
  f.detectChanges();
  TestBed.inject(HttpTestingController).expectOne('/api/v1/organizations/o1/billing').flush(b);
  await f.whenStable(); f.detectChanges();
  return f.nativeElement as HTMLElement;
}

describe('OrganizationBilling', () => {
  it('renders nothing when billing is off (self-hosted)', async () => {
    expect((await render({ ...base, enabled: false })).querySelector('section')).toBeNull();
  });
  it('offers the self-serve plans to the owner while unsubscribed', async () => {
    const el = await render(base);
    expect(el.querySelectorAll('.plan')).toHaveLength(1);
    expect(el.querySelector('.plan button')).not.toBeNull();
  });
  it('hides the plan list once subscribed and links the portal', async () => {
    const el = await render({ ...base, status: 'active', hasCustomer: true, currentPeriodEnd: '2026-12-01T00:00:00Z' });
    expect(el.querySelectorAll('.plan')).toHaveLength(0);
    expect(el.querySelectorAll('button')).toHaveLength(1);
  });
  it('non-owners see the status but no actions', async () => {
    expect((await render(base, false)).querySelectorAll('button')).toHaveLength(0);
  });
  it('colours the status', () => {
    expect(billingTone('active')).toBe('success');
    expect(billingTone('past_due')).toBe('danger');
    expect(billingTone('canceled')).toBe('neutral');
  });
});
