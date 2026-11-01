import { describe, expect, it } from 'vitest';
import { activeCount, parseSessionFilters, serializeSessionFilters, toSessionQuery } from './sessions.logic';

const b = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-02T00:00:00Z') };

describe('session filters in the URL', () => {
  it('parses known values and ignores junk', () => {
    const f = parseSessionFilters({ country: ' FR,DE ', hasError: 'true', rageClick: 'maybe', durMin: '12', durMax: 'abc', sort: 'nope', order: 'asc' });
    expect(f).toMatchObject({ country: 'FR,DE', hasError: 'true', rageClick: null, durMin: '12', durMax: null, sort: 'startedAt', order: 'asc' });
  });
  it('serializes defaults away and round-trips', () => {
    const f = parseSessionFilters({ url: '/pricing', sort: 'durationMs' });
    expect(serializeSessionFilters({ sort: 'startedAt', order: 'desc', url: f.url })).toEqual({ sort: null, order: null, url: '/pricing' });
    expect(parseSessionFilters(Object.fromEntries(Object.entries(serializeSessionFilters(f)).filter(([, v]) => v !== null)))).toEqual(f);
  });
  it('builds the API query: seconds to ms, global version and env, no empty keys', () => {
    const q = toSessionQuery(parseSessionFilters({ durMin: '30', country: 'fr, de' }), { env: 'prod', version: '1.5.0' }, b, 'cur');
    expect(q).toMatchObject({ durationMin: 30000, country: 'fr,de', environment: 'prod', appVersion: '1.5.0', cursor: 'cur', from: b.from.toISOString() });
    expect(q.url).toBeUndefined();
  });
  it('round-trips errorClick into the API query', () => {
    const f = parseSessionFilters({ errorClick: 'true' });
    expect(f.errorClick).toBe('true');
    expect(serializeSessionFilters({ errorClick: 'false' })).toEqual({ errorClick: 'false' });
    expect(toSessionQuery(f, { env: null, version: null }, b)).toMatchObject({ errorClick: 'true' });
    expect(toSessionQuery(parseSessionFilters({}), { env: null, version: null }, b).errorClick).toBeUndefined();
  });
  it('counts active filters, not sorting', () => {
    expect(activeCount(parseSessionFilters({ url: 'a', hasError: 'false', sort: 'errorCount' }))).toBe(2);
  });
});
