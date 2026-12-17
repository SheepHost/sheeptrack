import { personalDataUse, withoutPersonalData } from './personal-data';

describe('personal data in analysis queries', () => {
  it('finds a breakdown, then property filters anywhere the server looks', () => {
    expect(personalDataUse({ event: 'a', breakdown: { property: 'plan' } })).toBe('breakdown');
    expect(personalDataUse({ event: 'a', breakdown: { property: 'plan' }, filters: { properties: [{ key: 'k' }] } })).toBe('breakdown');
    expect(personalDataUse({ filters: { properties: [{ key: 'k', op: 'eq', value: 'x' }] } })).toBe('property_filter');
    expect(personalDataUse({ startProperties: [{ key: 'k' }] })).toBe('property_filter');
    expect(personalDataUse({ series: [{ event: 'a' }, { event: 'b', properties: [{ key: 'k' }] }] })).toBe('property_filter');
    expect(personalDataUse({ steps: [{ event: '$pageview', properties: [{ key: 'url' }] }] })).toBe('property_filter');
  });

  it('lets the rest through: empty lists, cohort or event breakdowns, plain events', () => {
    expect(personalDataUse({ event: 'a' })).toBeNull();
    expect(personalDataUse({ filters: { properties: [] }, startProperties: [], series: [{ event: 'a', properties: [] }] })).toBeNull();
    expect(personalDataUse({ breakdown: { cohort: 'c1' } })).toBeNull();
    expect(personalDataUse(null)).toBeNull();
    expect(personalDataUse('x')).toBeNull();
  });

  it('strips exactly what it found, and the result is no longer personal', () => {
    const q = { event: 'a', interval: 'day', breakdown: { property: 'plan' }, startProperties: [{ key: 'k' }], filters: { environment: 'prod', properties: [{ key: 'k' }] },
      series: [{ event: 'a', properties: [{ key: 'k' }] }], steps: [{ event: 'b', properties: [{ key: 'k' }] }] };
    const out = withoutPersonalData(q);
    expect(personalDataUse(out)).toBeNull();
    expect(out).toEqual({ event: 'a', interval: 'day', filters: { environment: 'prod', properties: undefined }, series: [{ event: 'a', properties: [] }], steps: [{ event: 'b', properties: [] }] });
    expect(q.breakdown).toEqual({ property: 'plan' }); // the input is not changed
  });
});
