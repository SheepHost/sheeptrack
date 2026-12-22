import { describe, expect, it } from 'vitest';
import { dayBound, focusFirstError, parseDecimal } from './forms';

describe('parseDecimal', () => {
  it('accepts a comma or a point, and nothing that is not a number', () => {
    expect(parseDecimal('2,5')).toBe(2.5);
    expect(parseDecimal(' 33.33 ')).toBe(33.33);
    expect(parseDecimal('0')).toBe(0);
    for (const s of ['', ' ', 'abc', '1,2,3', '5 %']) expect(parseDecimal(s)).toBeNaN();
  });
});

describe('focusFirstError', () => {
  const page = (html: string) => { document.body.innerHTML = html; focusFirstError(document.body); return document.activeElement?.id; };
  it('focuses the first field in error, or the field before a message that marks none', () => {
    expect(page('<input id="a"><input id="b" aria-invalid="true"><p role="alert">x</p><input id="c" aria-invalid="true">')).toBe('b');
    expect(page('<input id="a"><input id="b"><p role="alert">x</p><input id="c" aria-invalid="true">')).toBe('b');
  });
  it('does nothing without an error, and does not fail on a message with no field before it', () => {
    expect(page('<input id="a">')).toBe('');
    expect(page('<p role="alert">x</p><input id="a">')).toBe('');
  });
});

describe('dayBound', () => {
  it('is the local day, not the UTC one', () => {
    expect(dayBound('2026-03-29', '00:00:00.000')).toBe(new Date(2026, 2, 29).toISOString());
    expect(dayBound('2026-03-29', '23:59:59.999')).toBe(new Date(2026, 2, 29, 23, 59, 59, 999).toISOString());
    expect(dayBound('', '00:00:00.000')).toBeUndefined();
    expect(dayBound('nope', '00:00:00.000')).toBeUndefined();
  });
});
