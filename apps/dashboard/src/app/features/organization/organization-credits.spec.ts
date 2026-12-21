import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrganizationCredits } from './organization-credits';
import { CreditsView, LedgerEntry, OrganizationApi } from './organization.api';

const view = (balance: number) => ({ enabled: true, available: true, usable: true, balance, currency: 'eur', packs: [], rates: { events_per_1000: 5, replay_session: 2, replay_100mb: 10 },
  lastPackPoints: null, period: '2026-12', extra: { events: 0, replay_sessions: 0, replay_bytes: 0 }, pointsThisPeriod: 0 }) as unknown as CreditsView;
const line = (id: string, balanceAfter: number) => ({ id, kind: 'purchase', points: 1000, balanceAfter, createdAt: '2026-12-21T10:00:00Z', metadata: {} }) as unknown as LedgerEntry;

describe('OrganizationCredits back from Stripe', () => {
  afterEach(() => vi.useRealTimers());

  it('keeps looking until the points are in the history, then asks for the new balance once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const creditLedger = vi.fn(() => of({ items: [line('a', 1000)], nextCursor: null }));
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: OrganizationApi, useValue: { creditLedger } },
      { provide: ActivatedRoute, useValue: { snapshot: { queryParamMap: convertToParamMap({ credits: 'success' }) } } }] });
    const f = TestBed.createComponent(OrganizationCredits);
    f.componentRef.setInput('orgId', 'o1'); f.componentRef.setInput('credits', view(1000));
    const changed = vi.fn();
    f.componentInstance.changed.subscribe(changed);
    f.detectChanges();
    await vi.advanceTimersByTimeAsync(9000);
    expect(creditLedger).toHaveBeenCalledTimes(4); // the page itself, then three looks
    expect(changed).not.toHaveBeenCalled();
    creditLedger.mockImplementation(() => of({ items: [line('b', 6500), line('a', 1000)], nextCursor: null }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(changed).toHaveBeenCalledTimes(1);
    f.componentRef.setInput('credits', view(6500)); f.detectChanges();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(creditLedger).toHaveBeenCalledTimes(5);
  });
});
