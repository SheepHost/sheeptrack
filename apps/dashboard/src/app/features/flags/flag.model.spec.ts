import { describe, expect, it } from 'vitest';
import { diffSnapshots, fieldText, emptyForm, formToWrite, fromLocalInput, toLocalInput, parseValue, reachPreview, rowToForm, serverErrorField, inUseDetails } from './flag.model';
import type { FlagRow } from '../../core/api-product';

const row: FlagRow = {
  id: '1', projectId: 'p', key: 'new-checkout', environment: 'prod', name: 'N', description: '', active: true, rolloutPercent: 50,
  filters: [{ conditions: [{ property: 'country', operator: 'in', value: ['FR', 'ES'] }, { property: 'age', operator: 'gte', value: 18 }, { property: 'email', operator: 'is_set' }], rollout_percent: 20, variant: 'b' }],
  variants: [{ key: 'a', weight: 70 }, { key: 'b', weight: 30 }], payloads: { b: { color: 'red' } }, serverOnly: false,
  scheduleOn: null, scheduleOff: null, dependsOn: null, version: 3, updatedAt: '', updatedBy: null, effectiveActive: true,
};

describe('flag model', () => {
  it('round-trips rules through the form', () => {
    const { write, errors } = formToWrite(rowToForm(row));
    expect(errors).toEqual({});
    expect(write.filters).toEqual(row.filters);
    expect(write.variants).toEqual(row.variants);
    expect(write.payloads).toEqual(row.payloads);
    expect(write.rolloutPercent).toBe(50);
  });
  it('parses values by operator', () => {
    expect(parseValue('in', 'a, b ,,c').value).toEqual(['a', 'b', 'c']);
    expect(parseValue('gt', '3.5').value).toBe(3.5);
    expect(parseValue('gt', 'x').error).toBe('number');
    expect(parseValue('is_set', '').error).toBeUndefined();
    expect(parseValue('regex', '(').error).toBe('regexSyntax');
    expect(parseValue('eq', ' ').error).toBe('required');
  });
  it('reports field errors', () => {
    const f = emptyForm();
    f.key = 'bad key'; f.rollout = 120; f.variants = [{ key: 'a', weight: '60' }, { key: 'b', weight: '30' }];
    f.groups = [{ conditions: [{ property: '', operator: 'eq', value: '' }], rollout: '101', variant: '' }];
    f.payloads = [{ key: 'a', json: '{oops' }];
    expect(Object.keys(formToWrite(f).errors).sort()).toEqual(['groups.0.conditions.0', 'groups.0.rollout', 'key', 'payloads.0', 'rollout', 'variants']);
  });
  it('payload rows: an empty or repeated key is an error, not a silent overwrite', () => {
    const f = emptyForm();
    f.variants = [{ key: 'a', weight: '100' }];
    f.payloads = [{ key: 'a', json: '1' }, { key: ' a ', json: '2' }, { key: '', json: '3' }, { key: 'b', json: '{bad' }];
    const { errors, write } = formToWrite(f);
    expect(Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith('payloads.')))).toEqual({ 'payloads.1': 'payloadKey', 'payloads.2': 'payloadKey', 'payloads.3': 'json' });
    expect(write.payloads).toEqual({ a: 1 });
  });
  it('refuses a variant weight outside 0..100 even when the sum is 100', () => {
    const err = (weights: (number | string)[]) => { const f = emptyForm(); f.variants = weights.map((w, i) => ({ key: 'v' + i, weight: String(w) })); return formToWrite(f).errors['variants']; };
    expect(err([150, -50])).toBe('weight');
    expect(err([101])).toBe('weight');
    expect(err([-1, 101])).toBe('weight');
    expect(err([Number.NaN, 100])).toBe('weight');
    expect(err([100])).toBeUndefined(); // at the limit
    expect(err([0, 100])).toBeUndefined();
    expect(err([60, 30])).toBe('sum');
    expect(err(['', 100])).toBe('weight');
    expect(err(['33,5', '66.5'])).toBeUndefined(); // decimal comma
  });
  it('maps server messages to fields', () => {
    expect(serverErrorField('filters[1].conditions[0]: unsafe regex (nested quantifiers are not allowed)')).toEqual({ path: 'groups.1.conditions.0', text: 'unsafe regex (nested quantifiers are not allowed)' });
    expect(serverErrorField('variant weights must sum to 100').path).toBe('variants');
    expect(serverErrorField('dependsOn: flag "x" not found in prod').path).toBe('dependsOn');
  });
  it('previews reach per group and variant', () => {
    const r = reachPreview(rowToForm(row));
    expect(r).toHaveLength(1);
    expect(r[0].percent).toBe(20);
    expect(r[0].variants).toEqual([{ key: 'a', percent: 0 }, { key: 'b', percent: 20 }]);
    expect(reachPreview({ rollout: 40, groups: [], variants: [{ key: 'a', weight: '50' }, { key: 'b', weight: '50' }] })[0].variants[0].percent).toBe(20);
  });
  it('diffs snapshots', () => {
    const a = { ...row }, b = { ...row, active: false, rolloutPercent: 10 };
    expect(diffSnapshots(a, b).map((d) => d.field)).toEqual(['active', 'rolloutPercent']);
    // creation: what was given, not a line per empty field
    expect(diffSnapshots(null, a).map((d) => [d.field, d.before]).slice(0, 3)).toEqual([['name', ''], ['active', ''], ['rolloutPercent', '']]);
    expect(diffSnapshots(null, a).map((d) => d.field)).not.toContain('scheduleOn');
  });
  it('writes a history value for the reader, not as JSON', () => {
    const w = { t: (k: string, p?: Record<string, string | number>) => (p ? `${k}(${p['n']})` : k), date: (s: string) => `<${s}>`, number: String, pctSign: () => ' %' };
    const text = (f: string, v: unknown) => fieldText(f, v, w, [{ id: 'c1', name: 'Payants' }]);
    expect(text('active', false)).toBe('flags.off');
    expect(text('serverOnly', true)).toBe('flags.yes');
    expect(text('rolloutPercent', 50)).toBe('50 %');
    expect(text('scheduleOn', '2026-01-01T00:00:00Z')).toBe('<2026-01-01T00:00:00Z>');
    expect(text('variants', row.variants)).toBe('a 70 %, b 30 %');
    expect(text('filters', [...row.filters, { conditions: [{ property: '$cohort', operator: 'in', value: ['c1', 'gone'] }] }, { conditions: [] }])).toBe([
      'flags.group(1)flags.coloncountry flags.op.in FR, ES flags.and age flags.op.gte 18 flags.and email flags.op.is_set · flags.rollout 20 % · flags.forceVariant b',
      'flags.group(2)flags.colonflags.cohort flags.op.in Payants, gone', 'flags.group(3)flags.colonflags.everyone'].join('\n'));
    expect(text('payloads', { b: 1 })).toBe('{"b":1}');
  });
});

describe('canWriteFlag', () => {
  it('follows FR-FLG-09', async () => {
    const { canWriteFlag } = await import('./flag.model');
    expect(canWriteFlag('member', 'prod')).toBe(false);
    expect(canWriteFlag('member', 'dev')).toBe(true);
    expect(canWriteFlag('admin', 'prod')).toBe(true);
    expect(canWriteFlag('viewer', 'dev')).toBe(false);
    expect(canWriteFlag(undefined, 'dev')).toBe(false);
  });
});

describe('flag form edge cases', () => {
  it('refuses a payload keyed __proto__ (it would set the prototype of the payload map, not add a payload)', () => {
    const f = emptyForm(); f.key = 'k'; f.payloads = [{ key: '__proto__', json: '{"polluted":true}' }, { key: 'ok', json: '1' }];
    const { errors, write } = formToWrite(f);
    expect(errors['payloads.0']).toBe('payloadKey');
    expect(errors['payloads.1']).toBeUndefined();
    expect(Object.getPrototypeOf(write.payloads ?? {})).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
  it('an unparseable schedule date is null, not a RangeError', () => {
    expect(fromLocalInput('')).toBeNull();
    expect(fromLocalInput('not a date')).toBeNull();
    expect(fromLocalInput('2026-13-45T99:99')).toBeNull();
    expect(fromLocalInput('2026-03-29T12:00')).toBe(new Date(2026, 2, 29, 12, 0).toISOString());
    expect(toLocalInput('garbage')).toBe('');
    expect(toLocalInput(null)).toBe('');
    const f = emptyForm(); f.key = 'k'; f.scheduleOn = 'nope';
    expect(() => formToWrite(f)).not.toThrow();
    expect(formToWrite(f).write.scheduleOn).toBeNull();
  });
});

describe('inUseDetails', () => {
  it('reads the dependents and the running experiments of a refused delete', () => {
    expect(inUseDetails({ code: 'flag_in_use', message: 'x', dependentFlags: [{ id: '1', key: 'b' }, { id: '2', key: 'c' }], runningExperiments: [{ id: '3', name: 'Checkout test' }] }))
      .toEqual({ flags: ['b', 'c'], experiments: ['Checkout test'] });
    expect(inUseDetails({ code: 'flag_in_use' })).toEqual({ flags: [], experiments: [] });
    expect(inUseDetails({ code: 'flag_in_use', dependentFlags: 'nope', runningExperiments: [null, { name: 3 }, { name: 'ok' }] })).toEqual({ flags: [], experiments: ['ok'] });
  });
  it('is null for any other body, so another conflict keeps its own message', () => {
    for (const b of [null, undefined, 'conflict', 3, [], {}, { code: 'other' }, { message: 'The flag was modified concurrently' }]) expect(inUseDetails(b)).toBeNull();
  });
});
