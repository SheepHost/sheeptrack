import { convertToParamMap } from '@angular/router';
import { initialTab } from './organization-tab';

describe('initialTab', () => {
  const tab = (params: Record<string, string>) => initialTab(convertToParamMap(params));

  it('opens Plan when back from Stripe Checkout, whatever ?tab says', () => {
    expect(tab({ billing: 'success' })).toBe('plan');
    expect(tab({ billing: '' })).toBe('plan');
    expect(tab({ billing: 'cancel', tab: 'sso' })).toBe('plan');
  });

  it('follows ?tab for plan, sso and usage', () => {
    expect(tab({ tab: 'plan' })).toBe('plan');
    expect(tab({ tab: 'sso' })).toBe('sso');
    expect(tab({ tab: 'usage' })).toBe('usage');
  });

  it('opens Members otherwise', () => {
    expect(tab({})).toBe('members');
    expect(tab({ tab: 'members' })).toBe('members');
    expect(tab({ tab: 'audit' })).toBe('members');
    expect(tab({ tab: 'PLAN' })).toBe('members');
  });
});
