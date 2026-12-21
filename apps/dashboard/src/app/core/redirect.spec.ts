import { describe, expect, it } from 'vitest';
import { safeRedirect } from './redirect';

describe('safeRedirect', () => {
  it('keeps a path of the app', () => {
    for (const p of ['/', '/flags?org=1&project=2', '/invitation/abc-_1']) expect(safeRedirect(p)).toBe(p);
  });
  it('sends anything else home', () => {
    for (const p of [undefined, null, '', 'flags', '//evil.example', '/\\evil.example', '\\\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/\t/evil.example', '/\nx', ['/flags', '/x']]) expect(safeRedirect(p)).toBe('/');
  });
});
