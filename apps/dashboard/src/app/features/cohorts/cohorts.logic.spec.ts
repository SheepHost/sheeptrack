import { describe, expect, it } from 'vitest';
import { emptyRules, fromDefinition, parseCsvIds, ruleWithoutValue, toDefinition } from './cohorts.logic';

describe('cohorts.logic', () => {
  it('builds a definition and drops incomplete rows', () => {
    expect(toDefinition(emptyRules())).toBeNull();
    const d = toDefinition({ match: 'any', person: [{ key: 'plan', op: 'eq', value: 'pro' }, { key: ' ', op: 'eq' }], events: [{ event: 'purchase', countOp: 'gte', count: 2, days: 30 }] })!;
    expect(d.rules).toEqual([{ type: 'person', key: 'plan', op: 'eq', value: 'pro' }, { type: 'event', event: 'purchase', countOp: 'gte', count: 2, days: 30 }]);
  });
  it('round-trips server rules that use op for the count comparison', () => {
    const r = fromDefinition({ match: 'all', rules: [{ type: 'event', event: 'x', op: 'gte', count: 3, days: 7 }] });
    expect(r.events[0]).toMatchObject({ event: 'x', countOp: 'gte', count: 3, days: 7 });
  });
  it('a static cohort has no rules: the server stores {} as its definition, read as empty rules', () => {
    expect(fromDefinition({} as never)).toEqual(emptyRules());
    expect(fromDefinition(null)).toEqual(emptyRules());
  });
  it('parses CSV ids', () => {
    expect(parseCsvIds('distinct_id\n"u1"\nu2,extra\n\nu1\r\n')).toEqual(['u1', 'u2']);
    expect(parseCsvIds('distinct_id;name\nu1;Ana\n"a;b";x\n"say ""hi"",ok";y\n\'=cmd;z')).toEqual(['u1', 'a;b', 'say "hi",ok', '=cmd']);
  });
});

describe('cohort rules', () => {
  it('keep the property filters of an event rule (set through the API) when the cohort is opened and saved again', () => {
    const def = { match: 'all' as const, rules: [{ type: 'event' as const, event: 'buy', countOp: 'gte' as const, count: 1, days: 30, properties: [{ key: 'amount', op: 'gt' as const, value: 100 }] }] };
    expect(toDefinition(fromDefinition(def))).toEqual(def);
    const d = fromDefinition(def); d.events[0] = { ...d.events[0], count: 2 };
    expect(toDefinition(d)!.rules[0]).toMatchObject({ count: 2, properties: def.rules[0].properties });
  });
  it('send whole numbers in the range of the server', () => {
    const sent = (count: number, days: number) => { const r = toDefinition({ match: 'all', person: [], events: [{ event: 'x', countOp: 'gte', count, days }] })!.rules[0]; return [r.count, r.days]; };
    expect(sent(1.5, 6.4)).toEqual([2, 6]);
    expect(sent(-3, 0)).toEqual([1, 1]);
    expect(sent(Number.NaN, 9999)).toEqual([1, 400]);
  });
  it('name the person rule that has no usable value, before the server refuses it', () => {
    const first = (...person: object[]) => ruleWithoutValue({ match: 'all', events: [], person: person as never });
    expect(first({ key: 'plan', op: 'eq', value: '' })).toBe('plan');
    expect(first({ key: 'plan', op: 'eq', value: 'pro' }, { key: ' age ', op: 'gt', value: 'x' })).toBe('age');
    expect(first({ key: 'tag', op: 'in', value: [] })).toBe('tag');
    expect(first({ key: 'plan', op: 'set', value: '' }, { key: ' ', op: 'eq', value: '' }, { key: 'age', op: 'lte', value: 0 }, { key: 'vip', op: 'eq', value: false })).toBeNull();
  });
});
