import { describe, expect, it } from 'vitest';
import { creditState, ledgerDetail } from './credits.logic';
import { CreditsView, LedgerEntry } from './organization.api';

const view = (over: Partial<CreditsView>): CreditsView => ({
  enabled: true, balance: 500, available: true, usable: true, currency: 'eur', packs: [], rates: null, lastPackPoints: 1000,
  period: '2026-12', extra: { events: 0, replay_sessions: 0, replay_bytes: 0 }, pointsThisPeriod: 0, ...over,
});
const t = (k: string, p?: Record<string, string | number>) => `${k}${p ? JSON.stringify(p) : ''}`;
const n = (x: number) => String(x);

describe('credits', () => {
  it('state: not on this plan, off, used up, low, on', () => {
    expect(creditState(null).key).toBe('unavailable');
    expect(creditState(view({ available: false })).key).toBe('unavailable');
    expect(creditState(view({ enabled: false })).key).toBe('off');
    expect(creditState(view({ balance: 0 })).key).toBe('empty');
    expect(creditState(view({ balance: -3 })).tone).toBe('danger');
    expect(creditState(view({ balance: 199 })).key).toBe('low');
    expect(creditState(view({ balance: 200 })).key).toBe('on');
    expect(creditState(view({ balance: 5, lastPackPoints: null })).key).toBe('on'); // no pack bought: no low state
  });

  it('history detail: what a usage debit covers, the operator reason', () => {
    const base = { id: '1', points: -10, balanceAfter: 0, createdAt: '', actor: 'system' as const, period: '2026-12' };
    const usage: LedgerEntry = { ...base, kind: 'usage', details: { events: { units: 2, points: 10, amount: 2000 }, replay_bytes: { units: 1, points: 10, amount: 104857600 } } };
    expect(ledgerDetail(usage, t, n)).toBe('credits.detail.events{"n":"2000"} · credits.detail.storage{"n":"100"} · 2026-12');
    expect(ledgerDetail({ ...base, kind: 'grant', details: { reason: 'Goodwill' } }, t, n)).toBe('Goodwill');
    expect(ledgerDetail({ ...base, kind: 'purchase', details: { pack: 's' } }, t, n)).toBe('');
  });
});
