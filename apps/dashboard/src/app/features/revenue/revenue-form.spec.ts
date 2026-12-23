import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectsApi } from '../../core/api';
import { AnalyticsApi, RevenuePreview, RevenueSuggestions } from '../../core/api-analytics';
import { ObserveApi } from '../../core/api-observe';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { RevenueForm } from './revenue-form';
import { RevenueInvite } from './revenue-invite';

const sug = (event?: string): RevenueSuggestions => ({
  events: [{ name: 'purchase', count: 12 }, { name: 'order', count: 3 }],
  amounts: event === 'purchase' ? [{ key: 'total', count: 12, likely: true }, { key: 'items', count: 12, likely: false }] : event === 'order' ? [{ key: 'a', count: 3, likely: false }, { key: 'b', count: 3, likely: false }] : [],
  currencies: event === 'purchase' ? [{ key: 'cur', codes: ['EUR', 'USD'] }] : [],
});
const preview: RevenuePreview = { events: 12, refunds: 1, ignored: 2, buyers: 8, purchases: 9, amounts: [{ currency: 'EUR', amount: 90 }] };

describe('revenue setting', () => {
  beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); });
  afterEach(() => vi.useRealTimers());

  async function setup<T>(type: new () => T, o: { revenue?: object | null; can?: boolean; suggestions?: typeof sug; preview?: () => unknown } = {}) {
    const project = signal<Record<string, unknown>>({ id: 'p', revenue: o.revenue ?? null });
    const update = vi.fn((_id: string, _b: object) => of({}));
    const api = { eventNames: async () => [], revenueSuggestions: vi.fn((_p: string, e?: string) => of((o.suggestions ?? sug)(e))), revenuePreview: vi.fn((_p: string, _s: object) => (o.preview?.() ?? of(preview)) as never) };
    TestBed.configureTestingModule({ providers: [
      { provide: Workspace, useValue: { project, isAdmin: () => true, can: () => o.can ?? true, refresh: async () => undefined } },
      { provide: ProjectsApi, useValue: { update } }, { provide: AnalyticsApi, useValue: api }, { provide: ObserveApi, useValue: {} },
    ] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(type as never) as ComponentFixture<T>;
    const settle = async () => { for (let i = 0; i < 5; i++) { f.detectChanges(); await vi.advanceTimersByTimeAsync(500); } f.detectChanges(); };
    await settle();
    return { f, c: f.componentInstance as any, el: f.nativeElement as HTMLElement, api, update, settle, project };
  }
  const submit = new Event('submit');

  it('fills the three answers from what is received and shows the total before saving', async () => {
    const { c, el, api, update } = await setup(RevenueForm);
    expect(api.revenuePreview).toHaveBeenCalledWith('p', { event: 'purchase', amountProperty: 'total', currencyProperty: 'cur' });
    expect(el.querySelector('.preview')?.textContent).toMatch(/90[.,]00/);
    expect(update).not.toHaveBeenCalled();
    await Promise.all([c.save(submit), c.save(submit)]); // a double click
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('p', { revenue: { event: 'purchase', amountProperty: 'total', currencyProperty: 'cur' } });
  });

  it('an answer without the expected lists leaves an empty form that can still be filled in', async () => {
    const { c, settle } = await setup(RevenueForm, { suggestions: () => ({}) as RevenueSuggestions });
    expect(c.event()).toBe('');
    expect(c.canSave()).toBe(false);
    c.pickEvent('order'); await settle();
    c.pickAmount('total'); c.pickCurrency('c:EUR'); await settle();
    expect(c.canSave()).toBe(true);
  });

  it('several numbers and none named like an amount: the person chooses, nothing can be saved yet', async () => {
    const { c, settle, update, api } = await setup(RevenueForm);
    c.pickEvent('order'); await settle();
    expect(c.amount()).toBe('');
    expect(c.canSave()).toBe(false);
    await c.save(submit);
    expect(update).not.toHaveBeenCalled();
    c.pickAmount('b'); c.pickCurrency('c:CHF'); await settle();
    expect(api.revenuePreview).toHaveBeenLastCalledWith('p', { event: 'order', amountProperty: 'b', currency: 'CHF' });
    expect(c.canSave()).toBe(true);
  });

  it('a saved setting is shown as it is, and there is nothing to save until it changes', async () => {
    const { c, settle, update } = await setup(RevenueForm, { revenue: { event: 'purchase', amountProperty: 'old', currency: 'EUR' } });
    expect([c.event(), c.amount(), c.currency()]).toEqual(['purchase', 'old', 'c:EUR']);
    expect(c.canSave()).toBe(false);
    c.pickAmount('total'); await settle();
    expect(c.currency()).toBe('c:EUR');
    expect(c.canSave()).toBe(true);
    await c.turnOff();
    expect(update).toHaveBeenCalledWith('p', { revenue: null });
  });

  it('waits for the total, and still lets the setting be saved when it cannot be computed', async () => {
    const pending = new Subject<RevenuePreview>();
    const a = await setup(RevenueForm, { preview: () => pending });
    expect(a.c.canSave()).toBe(false);
    TestBed.resetTestingModule();
    const b = await setup(RevenueForm, { preview: () => throwError(() => new Error('down')) });
    expect(b.el.querySelector('.preview [role=alert]')).toBeTruthy();
    expect(b.c.canSave()).toBe(true);
  });

  it('is offered to an admin when a purchase event is received, until it is set up or put off', async () => {
    const { el, c, f, project, settle } = await setup(RevenueInvite);
    expect(el.textContent).toContain('purchase');
    c.later(); f.detectChanges();
    expect(el.textContent?.trim()).toBe('');
    project.set({ id: 'other', revenue: null }); await settle(); // put off for one project only
    expect(el.textContent).toContain('purchase');
    project.set({ id: 'other', revenue: { event: 'purchase' } }); await settle();
    expect(el.textContent?.trim()).toBe('');
  });

  it('is not offered, nor looked up, without the right to change the project; nor when nothing looks like a purchase', async () => {
    const a = await setup(RevenueInvite, { can: false });
    expect(a.api.revenueSuggestions).not.toHaveBeenCalled();
    expect(a.el.textContent?.trim()).toBe('');
    TestBed.resetTestingModule();
    const b = await setup(RevenueInvite, { suggestions: () => ({ events: [], amounts: [], currencies: [] }) });
    expect(b.el.textContent?.trim()).toBe('');
  });
});
