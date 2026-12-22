import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { ShareGrants } from './share-grants';

describe('ShareGrants', () => {
  beforeEach(() => sessionStorage.clear());

  it('keeps a grant per link for this tab until it expires, and forgets it on demand', () => {
    const g = TestBed.inject(ShareGrants);
    const now = Date.parse('2026-12-22T10:00:00Z');
    g.set('tokA', { grant: 'g1.a', expiresAt: '2026-12-22T11:00:00Z' }, now);
    expect(g.get('tokA', now)).toBe('g1.a');
    expect(g.get('tokB', now)).toBeNull();
    expect(g.get('tokA', Date.parse('2026-12-22T11:00:00Z'))).toBeNull();
    g.clear('tokA');
    expect(g.get('tokA', now)).toBeNull();
    expect(sessionStorage.getItem('st.share-grants')).not.toContain('g1.a');
  });

  it('survives a reload of the page (new service, same tab) and ignores broken storage', () => {
    const now = Date.parse('2026-12-22T10:00:00Z');
    TestBed.inject(ShareGrants).set('tok', { grant: 'g1.x', expiresAt: '2026-12-22T11:00:00Z' }, now);
    expect(new ShareGrants().get('tok', now)).toBe('g1.x');
    sessionStorage.setItem('st.share-grants', '{not json');
    expect(new ShareGrants().get('tok', now)).toBeNull();
  });
});
