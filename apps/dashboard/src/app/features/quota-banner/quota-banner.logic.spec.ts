import { describe, expect, it } from 'vitest';
import { Billing } from '../organization/organization.api';
import { bannerAlerts, bannerKey } from './quota-banner.logic';

const billing = (over: Partial<Billing>): Billing => ({ enabled: true, status: 'none', plan: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, hasCustomer: false, plans: [], ...over });

describe('quota banner', () => {
  it('nothing without alerts or on an older server', () => {
    expect(bannerAlerts(null)).toEqual([]);
    expect(bannerAlerts(billing({}))).toEqual([]);
  });

  it('percentages are rounded down and never under the level; quotas reached come first', () => {
    const b = billing({
      usage: { events: 999, replay_sessions: 12, replay_bytes: 0 },
      limits: { events_per_month: 1000, replay_sessions_per_month: 10 },
      alerts: [{ metric: 'events', level: 80 }, { metric: 'replay_sessions', level: 100 }],
    });
    expect(bannerAlerts(b)).toEqual([{ metric: 'replay_sessions', level: 100, pct: 120 }, { metric: 'events', level: 80, pct: 99 }]);
  });

  it('a missing limit or usage falls back to the level', () => {
    expect(bannerAlerts(billing({ alerts: [{ metric: 'replay_bytes', level: 100 }] }))).toEqual([{ metric: 'replay_bytes', level: 100, pct: 100 }]);
  });

  it('the hidden state changes with the organization, the month and the levels', () => {
    const a = [{ metric: 'events' as const, level: 80 as const, pct: 85 }];
    const b = [{ metric: 'events' as const, level: 100 as const, pct: 100 }];
    expect(bannerKey('o', '2026-12', a)).not.toBe(bannerKey('o', '2026-12', b));
    expect(bannerKey('o', '2026-12', a)).not.toBe(bannerKey('o', '2027-01', a));
    expect(bannerKey('o', '2026-12', a)).toBe(bannerKey('o', '2026-12', [{ ...a[0], pct: 90 }]));
  });

  it('writes the key as org|period|metric:level list', () => {
    expect(bannerKey('o', '2026-12', [{ metric: 'events', level: 80, pct: 85 }, { metric: 'replay_bytes', level: 100, pct: 100 }])).toBe('o|2026-12|events:80,replay_bytes:100');
    expect(bannerKey('o', '2026-12', [])).toBe('o|2026-12|');
  });
});
