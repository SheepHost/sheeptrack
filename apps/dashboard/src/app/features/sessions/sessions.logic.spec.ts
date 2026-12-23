import { describe, expect, it } from 'vitest';
import { activeCount, applySavedFilters, countryOptions, durationKey, durationPatch, flagFilterOptions, frustrationTone, nextInQueue, nextTri, withCurrent, parseSessionFilters, savedFilterParams, serializeSessionFilters, toSessionQuery } from './sessions.logic';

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
    const g = { env: null, version: null, cohort: 'in', notCohort: 'out' };
    expect(toSessionQuery(parseSessionFilters({}), g, b)).toMatchObject({ cohortIds: 'in', excludeCohortIds: 'out' });
    // a collection is listed whole, whatever the global filters
    expect(toSessionQuery(parseSessionFilters({ playlist: '3f2b8c1e-9a4d-4c2e-8b1a-1d2e3f4a5b6c' }), g, b)).not.toHaveProperty('cohortIds');
  });
  it('counts active filters, not sorting', () => {
    expect(activeCount(parseSessionFilters({ url: 'a', hasError: 'false', sort: 'errorCount' }))).toBe(2);
  });
  it('handles the frustration filter and sort, the seen filter and the playlist scope', () => {
    const f = parseSessionFilters({ frustrated: 'true', viewed: 'false', sort: 'frustrationScore', playlist: '0b0e5f0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b' });
    expect(f).toMatchObject({ frustrated: 'true', viewed: 'false', sort: 'frustrationScore', playlist: '0b0e5f0a-1c2d-4e5f-8a9b-0c1d2e3f4a5b' });
    expect(toSessionQuery(f, { env: null, version: null }, b)).toMatchObject({ frustrated: 'true', viewed: 'false', sort: 'frustrationScore', playlist: f.playlist });
    // a collection is listed whole: the period, environment and version do not cut it, the list's own filters still do
    const whole = toSessionQuery({ ...f, url: '/cart' }, { env: 'prod', version: '1.5.0' }, b, 'cur');
    expect(whole).toMatchObject({ playlist: f.playlist, url: '/cart', cursor: 'cur' });
    for (const k of ['from', 'to', 'environment', 'appVersion']) expect(k in whole, k).toBe(false);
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

describe('filter panel helpers', () => {
  it('keeps a value that is not in the list instead of dropping it', () => {
    const o = [{ value: 'FR', label: 'France' }];
    expect(withCurrent(o, 'FR')).toBe(o);
    expect(withCurrent(o, null)).toBe(o);
    expect(withCurrent(o, '')).toBe(o);
    expect(withCurrent(o, 'FR,DE', 'FR, DE')).toEqual([...o, { value: 'FR,DE', label: 'FR, DE' }]);
  });

  it('maps durations to presets and back, and keeps unknown combinations as custom', () => {
    const f = (durMin: string | null, durMax: string | null) => ({ durMin, durMax });
    expect(durationKey(f(null, null))).toBe('');
    expect(durationKey(f(null, '30'))).toBe('lt30');
    expect(durationKey(f('30', '300'))).toBe('30to300');
    expect(durationKey(f('300', null))).toBe('gt300');
    expect(durationKey(f('12', null))).toBe('custom');
    expect(durationKey(f('30', '29'))).toBe('custom');
    expect(durationPatch('30to300')).toEqual({ durMin: '30', durMax: '300' });
    expect(durationPatch('gt900')).toEqual({ durMin: '900', durMax: null });
    expect(durationPatch('')).toEqual({ durMin: null, durMax: null });
    expect(durationPatch('custom')).toEqual({});
    for (const k of ['lt30', '30to300', 'gt300', 'gt900']) expect(durationKey(durationPatch(k) as { durMin: string | null; durMax: string | null })).toBe(k);
  });

  it('cycles a yes/no chip: off, first state, second state, off (viewed starts on "not viewed")', () => {
    expect(nextTri('hasError', null)).toBe('true');
    expect(nextTri('hasError', 'true')).toBe('false');
    expect(nextTri('hasError', 'false')).toBeNull();
    expect(nextTri('viewed', null)).toBe('false');
    expect(nextTri('viewed', 'false')).toBe('true');
    expect(nextTri('viewed', 'true')).toBeNull();
  });

  it('lists countries by name, with codes the API takes, and no placeholder codes', () => {
    const fr = countryOptions('fr'), en = countryOptions('en');
    expect(fr.find((c) => c.value === 'FR')?.label).toBe('France');
    expect(en.find((c) => c.value === 'DE')?.label).toBe('Germany');
    expect(fr.length).toBeGreaterThan(200);
    expect(fr.every((c) => /^[A-Z]{2}$/.test(c.value) && c.label !== c.value)).toBe(true);
    expect(fr.map((c) => c.label)).toEqual([...fr.map((c) => c.label)].sort((a, b) => a.localeCompare(b, 'fr')));
    // one entry per country: DD (East Germany) reads "Germany" too, and no visit carries it
    for (const lang of ['fr', 'en']) { const labels = countryOptions(lang).map((c) => c.label); expect(labels.filter((l, i) => labels.indexOf(l) !== i), lang).toEqual([]); }
    for (const code of ['DE', 'FR', 'GB', 'RU', 'RS', 'XK', 'CW']) expect(fr.some((c) => c.value === code), code).toBe(true);
    expect(countryOptions('not-a-lang-$$')).toEqual([]);
  });

  it('builds flag choices: on/off for a boolean flag, one per variant plus off otherwise, sorted by key', () => {
    const o = flagFilterOptions([{ key: 'b', variants: [{ key: 'x' }, { key: 'y' }] }, { key: 'a', variants: null }, { key: 'c', variants: [] }], 'on', 'off');
    expect(o.map((x) => x.value)).toEqual(['a=true', 'a=false', 'b=x', 'b=y', 'b=false', 'c=true', 'c=false']);
    expect(flagFilterOptions([], 'on', 'off')).toEqual([]);
  });
});

describe('duration bounds', () => {
  it('puts a minimum above the maximum back in order, and keeps equal or single bounds', () => {
    expect(parseSessionFilters({ durMin: '600', durMax: '10' })).toMatchObject({ durMin: '10', durMax: '600' });
    expect(parseSessionFilters({ durMin: '10', durMax: '600' })).toMatchObject({ durMin: '10', durMax: '600' });
    expect(parseSessionFilters({ durMin: '60', durMax: '60' })).toMatchObject({ durMin: '60', durMax: '60' });
    expect(parseSessionFilters({ durMin: '9', durMax: '10' })).toMatchObject({ durMin: '9', durMax: '10' }); // numeric, not string, comparison
    expect(parseSessionFilters({ durMin: '100', durMax: '20' })).toMatchObject({ durMin: '20', durMax: '100' });
    expect(parseSessionFilters({ durMin: '60' })).toMatchObject({ durMin: '60', durMax: null });
    const f = parseSessionFilters({ durMin: '600', durMax: '10' });
    expect(toSessionQuery(f, { env: null, version: null }, b)).toMatchObject({ durationMin: 10_000, durationMax: 600_000 });
  });
});

describe('live filter', () => {
  it('is only on or off, and leaves the period out (it ends when the page was opened)', () => {
    expect([nextTri('live', null), nextTri('live', 'true')]).toEqual(['true', null]);
    expect(parseSessionFilters({ live: 'false' }).live).toBeNull();
    const q = toSessionQuery(parseSessionFilters({ live: 'true', country: 'FR' }), { env: 'prod', version: null }, b);
    expect(q).toMatchObject({ live: 'true', country: 'FR', environment: 'prod' });
    expect('from' in q || 'to' in q).toBe(false);
    expect(toSessionQuery(parseSessionFilters({}), { env: null, version: null }, b)).toMatchObject({ from: b.from.toISOString(), live: undefined });
  });
});
