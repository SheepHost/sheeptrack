import { describe, expect, it } from 'vitest';
import { parseGrant, parsePacks, parseRates, toMajor, toMinor } from './admin-credits.logic';

describe('credits operator forms', () => {
  it('grant: a non-zero whole number and a reason', () => {
    expect(parseGrant(' 500 ', ' Goodwill ')).toEqual({ ok: true, points: 500, reason: 'Goodwill' });
    expect(parseGrant('-100', 'Fix')).toEqual({ ok: true, points: -100, reason: 'Fix' });
    expect(parseGrant('0', 'x')).toMatchObject({ ok: false, errors: { points: 'admin.credits.pointsInvalid' } });
    expect(parseGrant('1.5', 'x')).toMatchObject({ ok: false });
    expect(parseGrant('2000000000', 'x')).toMatchObject({ ok: false });
    expect(parseGrant('10', '  ')).toMatchObject({ ok: false, errors: { reason: 'admin.credits.reasonInvalid' } });
  });

  it('money: major to minor units and back, at most two decimals', () => {
    expect(toMinor('10')).toBe(1000);
    expect(toMinor('10,5')).toBe(1050);
    expect(toMinor('0.50')).toBe(50);
    expect(toMinor('1.005')).toBeNull();
    expect(toMinor('-1')).toBeNull();
    expect(toMinor('abc')).toBeNull();
    expect(toMajor(1000)).toBe('10');
    expect(toMajor(1050)).toBe('10.50');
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
