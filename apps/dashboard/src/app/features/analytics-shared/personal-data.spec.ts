import { signal } from '@angular/core';
import en from '../../i18n/en.json';
import fr from '../../i18n/fr.json';
import type { Workspace } from '../../core/workspace';
import type { RoleRestriction } from '../../core/models';
import { personalDataGuard, personalDataUse, roleNotice, withoutPersonalData } from './personal-data';

const fill = (s: string, p?: Record<string, unknown>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p?.[k] ?? `{${k}}`));
const tOf = (dict: Record<string, string>) => (key: string, p?: Record<string, unknown>) => fill(dict[key] ?? key, p);
const role = (over: Partial<RoleRestriction> = {}): RoleRestriction =>
  ({ id: 'r1', name: 'Support', baseRole: 'member', removed: ['view_personal_data'], inactive: false, ...over });
const wsWith = (r: RoleRestriction | null) => ({ restriction: signal(r), can: () => !r?.removed.includes('view_personal_data') }) as unknown as Workspace;

describe('notices that name the custom role', () => {
  // What the server sends for a role it cannot read (strictFallback): a stand-in name, in English, meaningless to the member.
  const inactive = role({ id: 'gone', name: 'Custom role (unavailable)', baseRole: 'viewer', removed: ['view_replays', 'view_personal_data'], inactive: true });

  for (const [lang, dict] of [['en', en], ['fr', fr]] as const) {
    const t = tOf(dict as Record<string, string>);
    it(`${lang}: an active role is named; an inactive one gets the text written for it, never its stand-in name`, () => {
      for (const key of ['ana.personalData.notice', 'ana.personalData.stripped', 'cohorts.staticDenied', 'cohorts.personRulesDenied', 'cohorts.personRulesKept', 'dashboards.widgetDenied.breakdown']) {
        expect(dict[key as keyof typeof dict], key).toContain('{role}');
        expect(roleNotice(wsWith(role()), t, key)).toBe(t(key, { role: 'Support' }));
        expect(roleNotice(wsWith(inactive), t, key)).toBe(dict['capability.inactive']);
        expect(roleNotice(wsWith(inactive), t, key)).not.toContain('Custom role (unavailable)');
      }
      // Without a custom role the generic words stand in for the name.
      expect(roleNotice(wsWith(null), t, 'cohorts.staticDenied')).toBe(t('cohorts.staticDenied', { role: dict['capability.yourRole'] }));
    });
  }

  it('the analysis notice: none when allowed, the role name when restricted, the inactive text when the role cannot be applied', () => {
    const t = tOf(en);
    const q = { event: 'a', breakdown: { property: 'plan' } };
    expect(personalDataGuard(wsWith(null), t).notice(q)).toBeNull();
    expect(personalDataGuard(wsWith(role()), t).notice(q)).toBe(t('ana.personalData.stripped', { role: 'Support' }));
    expect(personalDataGuard(wsWith(role()), t).notice({ event: 'a' })).toBe(t('ana.personalData.notice', { role: 'Support' }));
    expect(personalDataGuard(wsWith(inactive), t).notice(q)).toBe(en['capability.inactive']);
    expect(personalDataGuard(wsWith(inactive), t).apply(q)).toEqual({ event: 'a' });
  });
});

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
