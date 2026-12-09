import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { invitationErrorKey } from './invitation.page';

const err = (status: number, error: unknown = {}) => new HttpErrorResponse({ status, error });

describe('invitationErrorKey', () => {
  it('no seat left on the organization (402 seats_exhausted)', () => expect(invitationErrorKey(err(402, { error: 'seats_exhausted' }))).toBe('invitation.seatsExhausted'));
  it('enforced SSO is its own answer, other 403 stay "another e-mail"', () => {
    expect(invitationErrorKey(err(403, { ssoRequired: true }))).toBe('invitation.ssoRequired');
    expect(invitationErrorKey(err(403, { message: 'Forbidden' }))).toBe('invitation.otherEmail');
  });
  it('unknown link, weak password, anything else', () => {
    expect(invitationErrorKey(err(404))).toBe('invitation.invalid');
    expect(invitationErrorKey(err(400))).toBe('auth.passwordHint');
    expect(invitationErrorKey(err(402, { error: 'other' }))).toBe('auth.network');
    expect(invitationErrorKey(new Error('x'))).toBe('auth.network');
  });
});
