import { describe, expect, it } from 'vitest';
import { emptyRules, fromDefinition, parseCsvIds, toDefinition } from './cohorts.logic';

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
