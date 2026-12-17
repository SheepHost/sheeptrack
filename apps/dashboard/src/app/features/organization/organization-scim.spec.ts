import { HttpErrorResponse } from '@angular/common/http';
import en from '../../i18n/en.json';
import { activityKey, scimErrorKey } from './organization-scim';

const err = (status: number) => new HttpErrorResponse({ status });

describe('scimErrorKey', () => {
  it('tells apart what each refused call means', () => {
    expect(scimErrorKey(err(402), 'create')).toBe('org.scim.moduleRequired');
    expect(scimErrorKey(err(403), 'role')).toBe('org.scim.forbidden');
    expect(scimErrorKey(err(409), 'create')).toBe('org.scim.tooManyTokens');
    expect(scimErrorKey(err(404), 'revoke')).toBe('org.scim.gone');
  });
  it('falls back to a generic message', () => {
    expect(scimErrorKey(err(500), 'create')).toBe('org.scim.failed');
    expect(scimErrorKey(err(409), 'role')).toBe('org.scim.failed');
    expect(scimErrorKey(new Error('offline'), 'revoke')).toBe('org.scim.failed');
  });
});

describe('activityKey', () => {
  it('has a label for every SCIM audit action the server writes', () => {
    const actions = ['scim.user.create', 'scim.user.update', 'scim.user.deactivate', 'scim.user.reactivate', 'scim.user.delete', 'scim.user.role',
      'scim.group.create', 'scim.group.update', 'scim.group.delete', 'scim.group.map', 'scim.settings', 'scim.token.create', 'scim.token.revoke'];
    expect(actions.filter((a) => !(activityKey(a) in (en as Record<string, string>)))).toEqual([]);
  });
});
