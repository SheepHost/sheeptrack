import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { AdminApi, AdminPrice, AdminProduct } from './admin.api';
import { AdminBillingPage, addedKey } from './admin-billing.page';

const price = (productKey: string, over: Partial<AdminPrice> = {}): AdminPrice => ({ stripePriceId: 'price_' + productKey, productKey, currency: 'eur', unitAmount: 1999, active: true, refreshedAt: null, createdAt: '2026-12-01T00:00:00Z', ...over });
const product = (key: string, kind: AdminProduct['kind'], prices: AdminPrice[] = [], active = kind === 'plan'): AdminProduct => ({ key, kind, name: key, description: '', active, sortOrder: 1, prices });

async function render(products: AdminProduct[]) {
  const api = {
    billingStatus: vi.fn(() => of({ multiTenant: true, secretKey: true, webhookSecret: true, mode: 'test', hosted: true, defaultCurrency: 'eur', prices: { active: 0, total: 0, unread: 0, lastRefresh: null }, apiBase: null })),
    billing: vi.fn(() => of({ settings: null, products })),
  };
  TestBed.configureTestingModule({ providers: [{ provide: AdminApi, useValue: api }] });
  const f = TestBed.createComponent(AdminBillingPage);
  for (let i = 0; i < 3; i++) { f.detectChanges(); await new Promise((r) => setTimeout(r, 0)); }
  f.detectChanges();
  return f.nativeElement as HTMLElement;
}
const row = (el: HTMLElement, key: string) => el.querySelector<HTMLElement>(`[data-test="product-${key}"]`);

describe('AdminBillingPage products', () => {
  it('offers a price field for the plans only: the server sells nothing else', async () => {
    const el = await render([product('premium', 'plan'), product('project', 'project'), product('sso', 'module', [price('sso')])]);
    expect(row(el, 'premium')!.querySelector('form')).not.toBeNull();
    expect(row(el, 'premium')!.querySelector('st-toggle')).not.toBeNull();
    expect(row(el, 'project')).toBeNull(); // nothing to manage
    expect(row(el, 'sso')!.querySelector('form')).toBeNull(); // an old price can still be removed
    expect(row(el, 'sso')!.querySelector('.prices button')).not.toBeNull();
  });
});

describe('addedKey', () => {
  it('says when the price that was added cannot be sold, and why', () => {
    expect(addedKey(price('premium'))).toBe('admin.billing.priceAdded');
    expect(addedKey(price('premium', { active: false }))).toBe('admin.billing.priceAddedUnsellable'); // yearly or archived
    expect(addedKey(price('premium', { active: false, unitAmount: null }))).toBe('admin.billing.priceAddedUnsellable'); // tiered
    expect(addedKey(price('premium', { active: false, unitAmount: null, currency: null }))).toBe('admin.billing.priceAddedUnread');
  });
});
