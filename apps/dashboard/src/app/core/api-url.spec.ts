import { describe, expect, it } from 'vitest';
import { apiUrl } from './api';

describe('apiUrl', () => {
  it('accepts normal ids and query strings', () => {
    expect(apiUrl('/projects/0192f1c2-7b1e/flags/abc-1_2')).toContain('/projects/0192f1c2-7b1e/flags/abc-1_2');
    expect(apiUrl('/x?a=1.2')).toContain('/x?a=1.2');
  });
  it.each(['/a/../b', '/a/..', '/a/%2e%2E/b', '/a/.%2e/b', '/a/b%2Fc', '/a/b%5Cc', '/a\\b', '/a/./b', '/a/.\t./b', '/a/.\n./b', '/a/%2e\r%2e/b', '/a/b c'])('refuses %s', (p) => {
    expect(() => apiUrl(p)).toThrow('Invalid API path');
  });
});
