import { describe, expect, it } from 'vitest';
import { activeCount, applySavedFilters, frustrationTone, nextInQueue, parseSessionFilters, savedFilterParams, serializeSessionFilters, toSessionQuery } from './sessions.logic';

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
  it('handles the frustration filter and sort, the seen filter and the playlist scope', () => {
    const f = parseSessionFilters({ frustrated: 'true', viewed: 'false', sort: 'frustrationScore', playlist: '0b0e5f0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b' });
    expect(f).toMatchObject({ frustrated: 'true', viewed: 'false', sort: 'frustrationScore', playlist: '0b0e5f0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b' });
    expect(toSessionQuery(f, { env: null, version: null }, b)).toMatchObject({ frustrated: 'true', viewed: 'false', sort: 'frustrationScore', playlist: f.playlist });
    expect(parseSessionFilters({ playlist: 'not-a-uuid' }).playlist).toBeNull();
    expect(parseSessionFilters({ playlist: '0b0e5f0a-1c2d-4e5f-0a9b-0c1d2e3f4a5b' }).playlist).toBeNull(); // invalid variant: the API refuses it
    expect(activeCount(f)).toBe(2);
  });
});

describe('saved filters playlists', () => {
  it('stores only the active filters and the non-default sort', () => {
    const f = parseSessionFilters({ url: '/cart', frustrated: 'true', sort: 'frustrationScore', playlist: '0b0e5f0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b' });
    expect(savedFilterParams(f)).toEqual({ url: '/cart', frustrated: 'true', sort: 'frustrationScore' });
  });
  it('applying one clears the other filters and the collection scope', () => {
    const q = applySavedFilters({ url: '/cart', bogus: 'x' });
    expect(q['url']).toBe('/cart');
    expect(q['country']).toBeNull();
    expect(q['playlist']).toBeNull();
    expect(q['bogus']).toBeUndefined();
  });
});

describe('frustration badge and queue', () => {
  it('maps the score to a tone', () => {
    expect(frustrationTone(0)).toBeNull();
    expect(frustrationTone(undefined)).toBeNull();
    expect(frustrationTone(4)).toBeNull();
    expect(frustrationTone(5)).toBe('warning');
    expect(frustrationTone(12)).toBe('danger');
  });
  it('finds the next session of the queue', () => {
    expect(nextInQueue(['a', 'b', 'c'], 'b')).toBe('c');
    expect(nextInQueue(['a', 'b', 'c'], 'c')).toBeNull();
    expect(nextInQueue(['a'], 'z')).toBeNull();
  });
});
