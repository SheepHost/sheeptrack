import { describe, expect, it } from 'vitest';
import { GB, MAX_PAID_PROJECTS, clampProjects, formatMoney, minorDigits, quote, sameSelection, usageRows } from './billing.logic';
import { BillingCatalog } from './organization.api';

const catalog: BillingCatalog = {
  enabled: true, defaultCurrency: 'eur', currencies: ['eur', 'usd', 'jpy'], free: { projects: 1 },
  project: { prices: { eur: { unitAmount: 900, interval: 'month' }, usd: { unitAmount: 1000, interval: 'month' } }, limitsPerProject: {} },
  modules: [
    { key: 'ai_replay', name: 'IA', description: '', prices: { eur: { unitAmount: 2900 }, usd: { unitAmount: 3200 }, jpy: { unitAmount: 4000 } } },
    { key: 'sso', name: 'SSO', description: '', prices: { eur: { unitAmount: 4900 } } },
  ],
};

describe('money', () => {
  it('uses the currency digits: cents for EUR, none for JPY', () => {
    expect(minorDigits('eur')).toBe(2);
    expect(minorDigits('jpy')).toBe(0);
    expect(formatMoney('fr', 'eur', 1250)).toMatch(/12,50/);
    expect(formatMoney('en', 'jpy', 4000)).toMatch(/4,000/);
  });
  it('does not throw on a bad currency code', () => {
    expect(formatMoney('en', 'not-a-code', 1250)).toBe('12.50 not-a-code');
  });
});

describe('clampProjects', () => {
  it('keeps an integer between 0 and the maximum', () => {
    expect([clampProjects(''), clampProjects('abc'), clampProjects(-3), clampProjects(2.7), clampProjects('5'), clampProjects(10_000), clampProjects(undefined)])
      .toEqual([0, 0, 0, 2, 5, MAX_PAID_PROJECTS, 0]);
  });
});

describe('quote', () => {
  it('adds the projects and the modules', () => {
    expect(quote(catalog, { currency: 'eur', paidProjects: 3, modules: ['ai_replay'] })).toEqual({ total: 2700 + 2900, projectsAmount: 2700, missing: [] });
  });
  it('0 paid project and no module costs nothing', () => {
    expect(quote(catalog, { currency: 'eur', paidProjects: 0, modules: [] }).total).toBe(0);
  });
  it('0 paid project does not need a project price in the currency', () => {
    expect(quote(catalog, { currency: 'jpy', paidProjects: 0, modules: ['ai_replay'] })).toEqual({ total: 4000, projectsAmount: 0, missing: [] });
  });
  it('flags what has no price in the currency and gives no total', () => {
    expect(quote(catalog, { currency: 'jpy', paidProjects: 2, modules: ['ai_replay', 'sso'] })).toEqual({ total: null, projectsAmount: null, missing: ['project', 'sso'] });
    expect(quote(catalog, { currency: 'usd', paidProjects: 1, modules: ['sso'] }).total).toBeNull();
  });
  it('an unknown module has no price', () => {
    expect(quote(catalog, { currency: 'eur', paidProjects: 0, modules: ['nope'] }).missing).toEqual(['nope']);
  });
});

describe('sameSelection', () => {
  it('ignores the order of the modules', () => {
    expect(sameSelection({ currency: 'eur', paidProjects: 1, modules: ['a', 'b'] }, { currency: 'eur', paidProjects: 1, modules: ['b', 'a'] })).toBe(true);
    expect(sameSelection({ currency: 'eur', paidProjects: 1, modules: ['a'] }, { currency: 'eur', paidProjects: 2, modules: ['a'] })).toBe(false);
    expect(sameSelection({ currency: 'eur', paidProjects: 1, modules: ['a'] }, { currency: 'usd', paidProjects: 1, modules: ['a'] })).toBe(false);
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
