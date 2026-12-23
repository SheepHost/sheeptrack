import { describe, expect, it } from 'vitest';
import { initialTab } from './organization.page';

const q = (params: Record<string, string>) => ({ has: (k: string) => k in params, get: (k: string) => params[k] ?? null });

describe('initialTab', () => {
  it('opens Plan when back from Stripe Checkout, whatever ?tab= says', () => {
    expect(initialTab(q({ billing: 'success' }))).toBe('plan');
    expect(initialTab(q({ billing: 'cancelled', tab: 'sso' }))).toBe('plan');
  });
  it('honours plan, sso, roles and usage', () => {
    expect(initialTab(q({ tab: 'plan' }))).toBe('plan');
    expect(initialTab(q({ tab: 'sso' }))).toBe('sso');
    expect(initialTab(q({ tab: 'roles' }))).toBe('roles');
    expect(initialTab(q({ tab: 'usage' }))).toBe('usage');
    expect(initialTab(q({ tab: 'data' }))).toBe('data');
    expect(initialTab(q({ tab: 'privacy' }))).toBe('privacy');
  });
  it('falls back to members', () => {
    expect(initialTab(q({}))).toBe('members');
    expect(initialTab(q({ tab: 'nope' }))).toBe('members');
    expect(initialTab(q({ tab: '' }))).toBe('members');
  });
});
