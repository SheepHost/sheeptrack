import { describe, expect, it } from 'vitest';
import { apiUrl, seg } from './api';

describe('apiUrl', () => {
  it('accepts normal ids and query strings', () => {
    expect(apiUrl('/projects/0192f1c2-7b1e/flags/abc-1_2')).toContain('/projects/0192f1c2-7b1e/flags/abc-1_2');
    expect(apiUrl('/x?a=1.2')).toContain('/x?a=1.2');
  });
  it('keeps an id holding ? or # inside its segment once encoded, and refuses a raw #', () => {
    expect(apiUrl(`/projects/${seg('abc?x=1#frag')}/flags`)).toBe('/api/v1/projects/abc%3Fx%3D1%23frag/flags');
    expect(() => apiUrl(`/projects/${seg('a/b')}`)).toThrow('Invalid API path');
    expect(() => apiUrl(`/projects/${seg('..')}`)).toThrow('Invalid API path');
    expect(new URL(apiUrl(`/projects/${seg('abc?x=1')}`), 'http://x').search).toBe('');
    expect(seg('0192f1c2-7b1e')).toBe('0192f1c2-7b1e');
    expect(() => apiUrl('/projects/abc#frag')).toThrow('Invalid API path');
  });
  it.each(['/a/../b', '/a/..', '/a/%2e%2E/b', '/a/.%2e/b', '/a/b%2Fc', '/a/b%5Cc', '/a\\b', '/a/./b', '/a/.\t./b', '/a/.\n./b', '/a/%2e\r%2e/b', '/a/b c'])('refuses %s', (p) => {
    expect(() => apiUrl(p)).toThrow('Invalid API path');
  });
});
