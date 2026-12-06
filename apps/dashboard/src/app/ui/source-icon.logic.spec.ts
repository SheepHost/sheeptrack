import { describe, expect, it } from 'vitest';
import { normalizeSource, sourceKey } from './source-icon.logic';

describe('sourceKey', () => {
  it('SRC-1: known networks, ignoring case, www and subdomains', () => {
    expect(sourceKey('reddit.com')).toBe('reddit');
    expect(sourceKey('l.facebook.com')).toBe('facebook');
    expect(sourceKey('m.facebook.com')).toBe('facebook');
    expect(sourceKey('WWW.LinkedIn.com')).toBe('linkedin');
    expect(sourceKey('t.co')).toBe('x');
    expect(sourceKey('LinkedIn')).toBe('linkedin');
    expect(sourceKey('https://www.youtube.com/watch?v=1')).toBe('youtube');
  });
  it('SRC-2: search, mail, direct', () => {
    expect(sourceKey('google.com')).toBe('google');
    expect(sourceKey('bing.com')).toBe('search');
    expect(sourceKey('newsletter')).toBe('mail');
    expect(sourceKey('mail.google.com')).toBe('mail');
    expect(sourceKey('(direct)')).toBe('direct');
  });
  it('SRC-3: unknown or empty never throws', () => {
    expect(sourceKey('my-blog.fr')).toBe('other');
    expect(sourceKey('')).toBe('direct');
    expect(sourceKey('   ')).toBe('direct');
    expect(sourceKey('(none)')).toBe('direct');
  });
  it('SRC-4: look-alike hosts stay generic', () => {
    expect(sourceKey('notreddit.com')).toBe('other');
    expect(sourceKey('reddit.com.evil.fr')).toBe('other');
    expect(sourceKey('fakex.com')).toBe('other');
  });
  it('normalizes scheme, path, port', () => {
    expect(normalizeSource('HTTPS://www.Reddit.com:443/r/x?y#z')).toBe('reddit.com');
  });
});
