import { ShareLink } from './settings.api';
import { canRevokeLink } from './settings-share.page';

const link = (over: Partial<ShareLink>): ShareLink => ({
  id: 'l', targetKind: 'replay', targetId: 's', createdAt: '2026-01-01T00:00:00Z', expiresAt: null, revokedAt: null, status: 'active', mine: false, ...over,
});

describe('canRevokeLink', () => {
  it('lets a member revoke their own active links only', () => {
    expect(canRevokeLink(link({ mine: true }), false)).toBe(true);
    expect(canRevokeLink(link({ mine: false }), false)).toBe(false);
  });
  it('lets an admin revoke any active link', () => {
    expect(canRevokeLink(link({ mine: false }), true)).toBe(true);
  });
  it('offers nothing on an expired or already revoked link', () => {
    for (const status of ['expired', 'revoked'] as const) {
      expect(canRevokeLink(link({ status, mine: true }), true)).toBe(false);
    }
  });
});
