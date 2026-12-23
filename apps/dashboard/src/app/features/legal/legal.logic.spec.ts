import { HttpErrorResponse } from '@angular/common/http';
import { describe, expect, it } from 'vitest';
import { acceptErrorKey, activeGrants, contractBody, dayText, utcText } from './legal.logic';

describe('contractBody', () => {
  it('takes the front matter off, and only it', () => {
    expect(contractBody('---\nversion: 1\ndate: 2027-01-01\n---\n\n# Title\n\n---\n\nend')).toBe('\n# Title\n\n---\n\nend');
    expect(contractBody('\ufeff---\r\nversion: 1\r\n---\r\nText')).toBe('Text');
    expect(contractBody('# No front matter\n---\nx\n---\n')).toBe('# No front matter\n---\nx\n---\n');
  });
});

describe('dates', () => {
  it('a day stays the same day in every time zone, and the first of the month is "1er" in French', () => {
    expect(dayText('fr', '2027-03-01')).toBe('1er mars 2027');
    expect(dayText('fr', '2027-03-11')).toBe('11 mars 2027');
    expect(dayText('en', '2027-03-01')).toBe('March 1, 2027');
    expect(dayText('en', 'soon')).toBe('soon');
  });
  it('the moment of an acceptance is written in UTC', () => {
    expect(utcText('en', '2026-12-31T23:59:59.900Z')).toMatch(/December 31, 2026 at 11:59:59\sPM UTC/);
    expect(utcText('en', '')).toBe('');
  });
});

describe('acceptErrorKey', () => {
  const err = (status: number, error?: string) => new HttpErrorResponse({ status, error: { error } });
  it('names what the reader can act on', () => {
    expect(['dpa_changed', 'dpa_already_accepted', 'dpa_draft', 'dpa_unavailable'].map((e) => acceptErrorKey(err(409, e))))
      .toEqual(['org.privacy.err.changed', 'org.privacy.err.already', 'org.privacy.err.unpublished', 'org.privacy.err.unpublished']);
    expect(acceptErrorKey(err(403, 'Forbidden'))).toBe('org.privacy.ownerOnly');
    expect([err(500), err(0), new Error('x')].map(acceptErrorKey)).toEqual(Array(3).fill('org.privacy.err.failed'));
  });
});

describe('activeGrants', () => {
  const g = (id: string, expiresAt: string, revokedAt: string | null = null) => ({ id, expiresAt, revokedAt, createdAt: '' });
  it('leaves out what is over or withdrawn, and one that ends now', () => {
    const now = Date.parse('2026-12-22T10:00:00Z');
    const list = [g('a', '2026-12-22T10:00:01Z'), g('now', '2026-12-22T10:00:00Z'), g('gone', '2027-01-01T00:00:00Z', '2026-12-22T09:00:00Z'), g('b', '2026-12-23T10:00:00Z')];
    expect(activeGrants(list, now).map((x) => x.id)).toEqual(['b', 'a']);
    expect(activeGrants([], now)).toEqual([]);
  });
});
