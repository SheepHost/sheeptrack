import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import en from '../../i18n/en.json';
import { I18n } from '../../core/i18n';
import type { RoleRestriction } from '../../core/models';
import { Workspace } from '../../core/workspace';
import { Toasts } from '../../ui';
import { AlertForm } from './alert-form';
import { AlertsApi } from './alerts.api';
import { AlertDraft, FunnelOption, emptyDraft } from './alerts.logic';

const plain: FunnelOption = { key: 'd1/w1', label: 'Shop · Checkout', funnel: { steps: [{ event: 'cart' }, { event: 'paid' }] } };
const byProps: FunnelOption = { key: 'd1/w2', label: 'Shop · Pro signups', funnel: { steps: [{ event: 'signup', properties: [{ key: 'plan', op: 'eq', value: 'pro' }] }, { event: 'paid' }] } };
const flush = () => new Promise((r) => setTimeout(r, 0));

/** The form, open, for a member whose custom role keeps (or removed) view_personal_data. */
async function setup(personal: boolean, restriction: RoleRestriction | null) {
  TestBed.configureTestingModule({
    providers: [
      { provide: Workspace, useValue: { can: () => personal, restriction: signal(restriction) } },
      { provide: AlertsApi, useValue: { preview: vi.fn(() => of({ value: 1, previous: null, changePct: null, wouldFire: false })) } },
      { provide: Toasts, useValue: { show: vi.fn() } },
    ],
  });
  await TestBed.inject(I18n).ready;
  const f = TestBed.createComponent(AlertForm);
  f.componentRef.setInput('projectId', 'p1');
  f.componentRef.setInput('funnels', [plain, byProps]);
  f.componentRef.setInput('open', true);
  f.detectChanges(); await flush(); f.detectChanges();
  const form = f.componentInstance as unknown as { d: { update(fn: (d: AlertDraft) => AlertDraft): void }; funnelOptions(): { value: string; label: string }[] };
  const show = async (metric: AlertDraft['metric']) => { form.d.update(() => ({ ...emptyDraft(), metric })); f.detectChanges(); await flush(); f.detectChanges(); };
  return { f, form, show, html: () => (f.nativeElement as HTMLElement).ownerDocument.body.innerHTML };
}

describe('AlertForm and custom roles', () => {
  it('a role with personal data: the URL filter and every saved funnel are offered', async () => {
    const { form, show, html } = await setup(true, null);
    await show('pageviews');
    expect(html()).toContain(en['alerts.form.urlContains']);
    expect(html()).not.toContain('data-testid="url-denied"');
    await show('funnel_conversion');
    expect(form.funnelOptions().map((o) => o.value)).toEqual(['', plain.key, byProps.key]);
  });

  it('a role without personal data: no URL filter (a notice says why) and no funnel whose steps filter on properties', async () => {
    const role: RoleRestriction = { id: 'r1', name: 'Support', baseRole: 'member', removed: ['view_personal_data'], inactive: false };
    const { form, show, html } = await setup(false, role);
    await show('pageviews');
    expect(html()).not.toContain(en['alerts.form.urlContains']);
    expect(html()).toContain('data-testid="url-denied"');
    expect(html()).toContain('Support');
    await show('funnel_conversion');
    expect(form.funnelOptions().map((o) => o.value)).toEqual(['', plain.key]);
  });
});

describe('AlertForm save', () => {
  it('a refused save goes to the first error, so the click never seems to do nothing', async () => {
    const { f, form } = await setup(true, null);
    f.componentRef.setInput('recipients', [{ userId: 'u1', name: 'Ann', email: 'ann@x.test' }]);
    const page = f.componentInstance as unknown as { save(): Promise<void> };
    form.d.update((d) => ({ ...d, name: '', threshold: '' })); f.detectChanges();
    await page.save(); f.detectChanges(); await f.whenStable();
    expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true'); // the name
    form.d.update((d) => ({ ...d, name: 'Errors', threshold: '5' })); f.detectChanges(); // only the channels are missing
    await page.save(); f.detectChanges(); await f.whenStable();
    expect(document.body.innerHTML).toContain(en['alerts.invalid.channels']);
    expect(document.activeElement?.closest('.person')?.textContent).toContain('Ann');
  });
});
