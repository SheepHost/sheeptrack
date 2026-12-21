import { describe, expect, it } from 'vitest';
import { AnimationGate, mergeLive, parseEventFilters, parseLiveEvent, parsePropFilters, propEntries, propsSummary, serializeEventFilters, toEventsQuery } from './events.logic';

const b = { from: new Date('2026-10-01T00:00:00Z'), to: new Date('2026-10-02T00:00:00Z') };

describe('event filters in the URL', () => {
  it('drops malformed property filters', () => {
    expect(parsePropFilters('not json')).toEqual([]);
    expect(parsePropFilters('[{"key":"plan","op":"eq","value":"pro"},{"key":"","op":"eq"},{"key":"x","op":"drop table"}]')).toEqual([{ key: 'plan', op: 'eq', value: 'pro' }]);
  });
  it('round-trips and builds the API query', () => {
    const f = parseEventFilters({ name: 'signup', props: '[{"key":"plan","op":"eq","value":"pro"}]' });
    expect(parseEventFilters(Object.fromEntries(Object.entries(serializeEventFilters(f)).filter(([, v]) => v)))).toEqual(f);
    const q = toEventsQuery(f, { env: 'prod', version: null }, b, 'c1');
    expect(q).toMatchObject({ name: 'signup', environment: 'prod', cursor: 'c1', limit: 50 });
    expect(JSON.parse(q.properties!)).toEqual(f.props);
    expect(q.appVersion).toBeUndefined();
  });
  it('summarizes scalar properties only', () => {
    expect(propsSummary({ a: 1, o: { x: 1 }, b: 'x', c: null, d: 'y', e: 'z' })).toBe('a=1, b=x, d=y');
  });
  it('splits scalar properties into shown pairs, a remainder count and a full tooltip', () => {
    expect(propEntries({ a: 1, o: { x: 1 }, b: 'x', c: null, d: 'y', e: 'z' }, 2)).toEqual({ shown: [{ k: 'a', v: '1' }, { k: 'b', v: 'x' }], rest: 2, all: 'a=1\nb=x\nd=y\ne=z' });
    expect(propEntries({})).toEqual({ shown: [], rest: 0, all: '' });
  });
});

describe('live feed', () => {
  const row = { id: 'e1', ts: '2026-10-25T10:00:00Z', name: 'x', distinctId: 'u', personId: 'u', sessionId: null, environment: 'prod', props: {} };
  it('parses SSE data and rejects the rest', () => {
    expect(parseLiveEvent(JSON.stringify(row))).toEqual(row);
    expect(parseLiveEvent('{"message":"db down"}')).toBeNull();
    expect(parseLiveEvent('nope')).toBeNull();
    expect(parseLiveEvent(undefined)).toBeNull();
  });
  it('stops animating above 5 arrivals per second and when hidden', () => {
    const g = new AnimationGate();
    const r = [0, 100, 200, 300, 400, 500].map((t) => g.allow(t, false));
    expect(r).toEqual([true, true, true, true, true, false]);
    expect(g.allow(2000, false)).toBe(true); // calm again
    expect(g.allow(2100, true)).toBe(false);
  });
  it('merges newest first without duplicates, bounded', () => {
    const a = mergeLive([], row), again = mergeLive(a, row);
    expect(again).toHaveLength(1);
    expect(mergeLive([row], { ...row, id: 'e2' }, 1).map((r) => r.id)).toEqual(['e2']);
  });
  it('an event that arrives late takes its place in time, not the top', () => {
    const at = (id: string, ts: string) => ({ id, ts });
    let rows = [at('c', '2026-12-21T10:00:03Z'), at('a', '2026-12-21T10:00:01Z')];
    rows = mergeLive(rows, at('b', '2026-12-21T11:00:02+01:00'));
    rows = mergeLive(rows, at('old', '2026-12-20T10:00:00Z'));
    rows = mergeLive(rows, at('d', '2026-12-21T10:00:04.500Z'));
    expect(rows.map((r) => r.id)).toEqual(['d', 'c', 'b', 'a', 'old']);
    expect(mergeLive(rows, at('older', '2026-12-19T10:00:00Z'), 5).map((r) => r.id)).toEqual(['d', 'c', 'b', 'a', 'old']); // full: the oldest goes
  });
});

describe('property filters without a value', () => {
  it('drops eq / neq / contains with no or an empty value (a hand-edited link), keeps set / not_set which take none', () => {
    const raw = JSON.stringify([
      { key: 'a', op: 'eq' }, { key: 'b', op: 'neq', value: '' }, { key: 'c', op: 'contains', value: 3 },
      { key: 'd', op: 'eq', value: 'x' }, { key: 'e', op: 'set' }, { key: 'f', op: 'not_set', value: 'ignored' },
    ]);
    expect(parsePropFilters(raw)).toEqual([{ key: 'd', op: 'eq', value: 'x' }, { key: 'e', op: 'set' }, { key: 'f', op: 'not_set' }]);
  });
});
