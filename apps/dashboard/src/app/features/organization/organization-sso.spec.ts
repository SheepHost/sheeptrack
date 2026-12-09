import { HttpErrorResponse } from '@angular/common/http';
import { ssoErrorKey } from './organization-sso';

const err = (status: number) => new HttpErrorResponse({ status });

describe('ssoErrorKey', () => {
  it('tells apart what each refused call means', () => {
    expect(ssoErrorKey(err(402), 'save')).toBe('org.sso.moduleRequired');
    expect(ssoErrorKey(err(403), 'add')).toBe('org.sso.forbidden');
    expect(ssoErrorKey(err(400), 'save')).toBe('org.sso.invalidConnection');
    expect(ssoErrorKey(err(400), 'add')).toBe('org.sso.invalidDomain');
    expect(ssoErrorKey(err(409), 'add')).toBe('org.sso.domainTaken');
    expect(ssoErrorKey(err(409), 'verify')).toBe('org.sso.domainTaken');
    expect(ssoErrorKey(err(409), 'enforce')).toBe('org.sso.enforceNeeds');
    expect(ssoErrorKey(err(422), 'verify')).toBe('org.sso.txtMissing');
    expect(ssoErrorKey(err(404), 'remove')).toBe('org.sso.gone');
  });
  it('falls back to a generic message', () => {
    expect(ssoErrorKey(err(500), 'save')).toBe('org.sso.failed');
    expect(ssoErrorKey(err(422), 'save')).toBe('org.sso.failed');
    expect(ssoErrorKey(new Error('offline'), 'verify')).toBe('org.sso.failed');
    expect(ssoErrorKey(null, 'add')).toBe('org.sso.failed');
  });
});
