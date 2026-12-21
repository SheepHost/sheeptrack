import { describe, expect, it } from 'vitest';
import { parseGrant, parsePacks, parseRates, toMajor } from './admin-credits.logic';

describe('credits operator forms', () => {
  it('grant: a non-zero whole number and a reason', () => {
    expect(parseGrant(' 500 ', ' Goodwill ')).toEqual({ ok: true, points: 500, reason: 'Goodwill' });
    expect(parseGrant('-100', 'Fix')).toEqual({ ok: true, points: -100, reason: 'Fix' });
    expect(parseGrant('0', 'x')).toMatchObject({ ok: false, errors: { points: 'admin.credits.pointsInvalid' } });
    expect(parseGrant('1.5', 'x')).toMatchObject({ ok: false });
    expect(parseGrant('2000000000', 'x')).toMatchObject({ ok: false });
    expect(parseGrant('10', '  ')).toMatchObject({ ok: false, errors: { reason: 'admin.credits.reasonInvalid' } });
  });

  it('money: a saved price comes back as it was typed, in EUR and in JPY', () => {
    expect([toMajor(1000, 'eur'), toMajor(1050, 'eur'), toMajor(1500, 'jpy'), toMajor(1000, 'jpy')]).toEqual(['10', '10.50', '1500', '1000']);
    const prices = { eur: 1050, jpy: 1500 };
    const typed = Object.fromEntries(Object.entries(prices).map(([c, m]) => [c, toMajor(m, c)]));
    expect(parsePacks([{ id: 's', points: '10', prices: typed }])).toEqual({ ok: true, packs: [{ id: 's', points: 10, prices }] });
  });

  it('packs: at least 50 in the smallest unit, and no decimals in a currency that has none', () => {
    const errorsOf = (prices: Record<string, string>) => { const r = parsePacks([{ id: 's', points: '10', prices }]); return r.ok ? {} : r.errors; };
    expect(errorsOf({ eur: '0.50', jpy: '50' })).toEqual({});
    expect(errorsOf({ eur: '0.49', jpy: '49' })).toEqual({ '0.eur': 'admin.credits.priceInvalid', '0.jpy': 'admin.credits.priceInvalidWhole' });
    expect(errorsOf({ jpy: '1500.5' })).toEqual({ '0.jpy': 'admin.credits.priceInvalidWhole' });
  });

  it('packs: checked like the server; an empty price cell is not sold in that currency', () => {
    expect(parsePacks([{ id: 'S', points: '1000', prices: { eur: '10', usd: '' } }])).toEqual({ ok: true, packs: [{ id: 's', points: 1000, prices: { eur: 1000 } }] });
    const bad = parsePacks([
      { id: 'a', points: '0', prices: { eur: '0.49' } },
      { id: 'a', points: '10', prices: { eur: '' } },
      { id: 'bad id', points: '10', prices: { eur: '5' } },
    ]);
    expect(bad).toEqual({ ok: false, errors: { '0.points': 'admin.credits.pointsPackInvalid', '0.eur': 'admin.credits.priceInvalid', '1.id': 'admin.credits.idTwice', '1.price': 'admin.credits.priceNeeded', '2.id': 'admin.credits.idInvalid' } });
    expect(parsePacks([])).toEqual({ ok: true, packs: [] });
  });

  it('rates: whole numbers from 0', () => {
    expect(parseRates({ events_per_1000: '5', replay_session: '0', replay_100mb: '10' })).toEqual({ ok: true, rates: { events_per_1000: 5, replay_session: 0, replay_100mb: 10 } });
    expect(parseRates({ events_per_1000: '-1', replay_session: '1.5', replay_100mb: '' })).toEqual({ ok: false, errors: { events_per_1000: 'admin.credits.rateInvalid', replay_session: 'admin.credits.rateInvalid', replay_100mb: 'admin.credits.rateInvalid' } });
  });
});
