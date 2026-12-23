import { describe, expect, it } from 'vitest';
import { GB, MAX_SEATS, chargesNow, clampSeats, extraModules, upcomingModules, formatMoney, minorDigits, moneyText, parseMoney, planAction, planTotal, projectsRow, refusalText, seatFloor, usageRows } from './billing.logic';
import { BillingCatalog } from './organization.api';

const catalog: BillingCatalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd'],
  plans: [
    { key: 'free', name: 'Free', prices: {}, limits: { events_per_month: 50_000 }, modules: [], projects: 1 },
    { key: 'premium', name: 'Premium', prices: { eur: { unitAmount: 1999, interval: 'month' }, usd: { unitAmount: 2199, interval: 'month' } }, limits: {}, modules: ['extended_replay', 's3_export'], projects: null },
    { key: 'enterprise', name: 'Enterprise', prices: { eur: { unitAmount: 1499, interval: 'month', perSeat: true, minSeats: 3 } }, limits: {}, modules: ['extended_replay', 's3_export', 'sso', 'audit_log_advanced'], projects: null },
  ],
};

describe('money', () => {
  it('uses the currency digits: cents for EUR, none for JPY', () => {
    expect(minorDigits('eur')).toBe(2);
    expect(minorDigits('jpy')).toBe(0);
    expect(formatMoney('fr', 'eur', 1250)).toMatch(/12,50/);
    expect(formatMoney('en', 'jpy', 4000)).toMatch(/4,000/);
  });
  it('counts HUF, ISK and UGX in hundredths and MGA in units, as Stripe does (Intl says otherwise)', () => {
    expect(['huf', 'ISK', 'ugx', 'mga', 'kwd'].map(minorDigits)).toEqual([2, 2, 2, 0, 3]);
    expect(formatMoney('en', 'huf', 199_900)).toMatch(/1,999\.00/);
  });
  it('reads a typed amount in the smallest unit of the currency, and writes it back', () => {
    expect(['10', '10.5', '10,50', '0.29', '19.99'].map((v) => parseMoney(v, 'eur'))).toEqual([1000, 1050, 1050, 29, 1999]);
    expect(parseMoney(' 1500 ', 'JPY')).toBe(1500);
    expect(parseMoney('1.234', 'kwd')).toBe(1234);
    for (const v of ['15.5', '15,00', '15.']) expect(parseMoney(v, 'jpy'), v).toBeNull();
    for (const v of ['', '-1', '1.005', 'abc', '1,000.00', '99999999']) expect(parseMoney(v, 'eur'), v).toBeNull();
    for (const [n, c, text] of [[1999, 'eur', '19.99'], [1000, 'eur', '10.00'], [1500, 'jpy', '1500'], [0, 'eur', '0.00']] as const) {
      expect(moneyText(n, c)).toBe(text);
      expect(parseMoney(text, c)).toBe(n);
    }
  });
  it('does not throw on a bad currency code', () => {
    expect(formatMoney('en', 'not-a-code', 1250)).toBe('12.50 not-a-code');
  });
});

describe('clampSeats', () => {
  it('keeps an integer between the floor (at least 3) and the maximum', () => {
    expect([clampSeats('', 3), clampSeats('abc', 3), clampSeats(-3, 3), clampSeats(1, 3), clampSeats(2, 3), clampSeats(3, 3), clampSeats(4.9, 3), clampSeats('7', 3), clampSeats(100_000, 3), clampSeats(undefined, 3)])
      .toEqual([3, 3, 3, 3, 3, 3, 4, 7, MAX_SEATS, 3]);
  });
  it('never goes under the members: the floor wins over a smaller typed number', () => {
    expect([clampSeats(3, 8), clampSeats(8, 8), clampSeats(9, 8), clampSeats('x', 8)]).toEqual([8, 8, 9, 8]);
    expect(clampSeats(5, 0)).toBe(5);
    expect(clampSeats(1, 0)).toBe(3);
  });
  it('seatFloor: the server minimum or the members, whichever is higher', () => {
    expect([seatFloor(3, 1), seatFloor(3, 3), seatFloor(3, 9), seatFloor(undefined, undefined), seatFloor(undefined, 5)]).toEqual([3, 3, 9, 3, 5]);
  });
});

describe('planTotal', () => {
  const [, premium, enterprise] = catalog.plans;
  it('Premium is flat, whatever the seats', () => {
    expect(planTotal(premium, 'eur', 1)).toBe(1999);
    expect(planTotal(premium, 'eur', 40)).toBe(1999);
  });
  it('Enterprise is per seat', () => {
    expect(planTotal(enterprise, 'eur', 3)).toBe(4497);
    expect(planTotal(enterprise, 'eur', 10)).toBe(14990);
  });
  it('no price in the currency (or no plan) gives no total', () => {
    expect(planTotal(enterprise, 'usd', 3)).toBeNull();
    expect(planTotal(premium, 'jpy', 1)).toBeNull();
    expect(planTotal(undefined, 'eur', 3)).toBeNull();
  });
});

describe('extraModules', () => {
  it('Enterprise adds sso and the audit log to Premium; Premium shows its own two', () => {
    expect(extraModules(catalog, 'enterprise')).toEqual(['sso', 'audit_log_advanced']);
    expect(extraModules(catalog, 'premium')).toEqual(['extended_replay', 's3_export']);
    expect(extraModules(catalog, 'free')).toEqual([]);
    expect(extraModules(null, 'enterprise')).toEqual([]);
  });

  it('upcoming modules follow the same rule, apart from the granted ones', () => {
    const c = { ...catalog, plans: catalog.plans.map((p) => ({ ...p, upcoming: p.key === 'premium' ? ['alerts'] : p.key === 'enterprise' ? ['alerts', 'scim'] : [] })) };
    expect(extraModules(c, 'premium', 'upcoming')).toEqual(['alerts']);
    expect(extraModules(c, 'enterprise', 'upcoming')).toEqual(['scim']);
    expect(upcomingModules(c)).toEqual(['alerts', 'scim']);
    expect(upcomingModules(catalog)).toEqual([]); // a server without the field
    expect(upcomingModules(null)).toEqual([]);
  });
});

describe('planAction', () => {
  it('no live subscription: every sold plan is a first subscription', () => {
    expect([planAction('premium', 'free', false, null, 3), planAction('enterprise', 'free', false, null, 3)]).toEqual(['subscribe', 'subscribe']);
  });
  it('the current plan is "current"; Enterprise with other seats is a seat change', () => {
    expect(planAction('premium', 'premium', true, null, 3)).toBe('current');
    expect(planAction('enterprise', 'enterprise', true, 5, 5)).toBe('current');
    expect(planAction('enterprise', 'enterprise', true, 5, 6)).toBe('seats');
    expect(planAction('enterprise', 'enterprise', true, 5, 4)).toBe('seats');
    expect(planAction('enterprise', 'enterprise', true, null, 3)).toBe('seats'); // an old subscription without seat cap: moves to paid seats
    // a decrease is scheduled: choosing what is paid now again keeps it (no charge); other choices are unchanged
    expect(planAction('premium', 'premium', true, null, 3, true)).toBe('keep');
    expect(planAction('enterprise', 'enterprise', true, 8, 8, true)).toBe('keep');
    expect(planAction('enterprise', 'enterprise', true, 8, 6, true)).toBe('seats');
    expect(planAction('premium', 'enterprise', true, 8, 8, true)).toBe('downgrade');
    expect(planAction('enterprise', 'free', false, null, 3, true)).toBe('subscribe');
    expect(chargesNow('keep', 8, 8)).toBe(false);
  });
  it('up and down', () => {
    expect(planAction('enterprise', 'premium', true, null, 3)).toBe('upgrade');
    expect(planAction('premium', 'enterprise', true, 5, 5)).toBe('downgrade');
  });
  it('Starter sits between Free and Premium', () => {
    expect(planAction('starter', 'free', false, null, 3)).toBe('subscribe');
    expect(planAction('starter', 'starter', true, null, 3)).toBe('current');
    expect([planAction('premium', 'starter', true, null, 3), planAction('enterprise', 'starter', true, null, 3)]).toEqual(['upgrade', 'upgrade']);
    expect([planAction('starter', 'premium', true, null, 3), planAction('starter', 'enterprise', true, 5, 5)]).toEqual(['downgrade', 'downgrade']);
    expect(planAction('premium', 'premium', true, null, 3, true)).toBe('keep'); // Starter scheduled
  });
});

describe('usageRows', () => {
  it('computes percentages, caps at 100 and colours near and over the limit', () => {
    const rows = usageRows({ events: 500, replay_sessions: 90, replay_bytes: 5 * GB }, { events_per_month: 1000, replay_sessions_per_month: 100, replay_bytes_per_month: 4 * GB });
    expect(rows.map((r) => [r.pct, r.tone])).toEqual([[50, 'ok'], [90, 'warn'], [100, 'danger']]);
  });
  it('no limit means no bar; a missing usage is 0', () => {
    const rows = usageRows(undefined, undefined);
    expect(rows.every((r) => r.pct === null && r.used === 0 && r.limit === null)).toBe(true);
  });
  it('a limit of 0 is full as soon as something is used', () => {
    expect(usageRows({ events: 0 }, { events_per_month: 0 })[0].pct).toBe(0);
    expect(usageRows({ events: 1 }, { events_per_month: 0 })[0].pct).toBe(100);
  });
});

describe('projectsRow', () => {
  it('fills up to the cap without alarm and warns only above it', () => {
    expect([projectsRow(0, 5), projectsRow(1, 1), projectsRow(5, 5), projectsRow(6, 5), projectsRow(3, 0)].map((r) => [r!.pct, r!.tone]))
      .toEqual([[0, 'ok'], [100, 'ok'], [100, 'ok'], [100, 'warn'], [100, 'warn']]);
  });
  it('unlimited has no bar; an older server has no row', () => {
    expect(projectsRow(40, null)).toMatchObject({ limit: null, pct: null, tone: 'ok' });
    expect(projectsRow(2, undefined)).toBeNull();
    expect(projectsRow(undefined, 5)).toBeNull();
  });
});

describe('refusalText', () => {
  const t = (k: string, p?: Record<string, string | number>) => k + (p?.['plan'] ? ':' + p['plan'] : '');
  it('a refused upgrade with a kept plan names that plan', () => {
    expect(refusalText(t, { status: 402, error: { error: 'payment_failed_kept', plan: 'premium', message: 'x' } })).toBe('org.billing.refused.payment_failed_kept:org.billing.plan.premium');
  });
});

describe('chargesNow', () => {
  it('an upgrade is invoiced at once', () => expect(chargesNow('upgrade', null, 3)).toBe(true));
  it('more seats are invoiced at once, fewer or the same are not', () => {
    expect(chargesNow('seats', 5, 6)).toBe(true);
    expect(chargesNow('seats', 5, 4)).toBe(false);
    expect(chargesNow('seats', 5, 5)).toBe(false);
  });
  it('capping seats on a plan that had none counts as more seats', () => expect(chargesNow('seats', null, 3)).toBe(true));
  it('a downgrade, a first subscription and the current plan are not', () => {
    expect(chargesNow('downgrade', 5, 3)).toBe(false);
    expect(chargesNow('subscribe', null, 3)).toBe(false);
    expect(chargesNow('current', 5, 5)).toBe(false);
  });
});
