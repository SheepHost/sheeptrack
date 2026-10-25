import { describe, expect, it } from 'vitest';
import { forwardTarget } from './login.forward';

describe('forwardTarget', () => {
  it('routes the e-mail verification link', () => {
    expect(forwardTarget('/verify-email?token=abc')).toEqual({ path: ['/login', 'verify-email'], queryParams: { token: 'abc' } });
  });
  it('routes the OIDC TOTP step, with or without the redirect to overview', () => {
    expect(forwardTarget('/?totp=required')?.path).toEqual(['/login', 'totp']);
    expect(forwardTarget('/overview?totp=required')?.path).toEqual(['/login', 'totp']);
  });
  it('ignores anything else', () => {
    expect(forwardTarget(undefined)).toBeNull();
    expect(forwardTarget('/flags')).toBeNull();
    expect(forwardTarget('//evil.example')).toBeNull();
  });
});
