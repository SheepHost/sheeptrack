import { describe, expect, it } from 'vitest';
import { contrast, mixSrgb, parseCssColor, pickText, type Rgb } from './cell-color';
import { intensity } from './retention.logic';

describe('parseCssColor', () => {
  it('reads the serialisations getComputedStyle produces', () => {
    expect(parseCssColor('rgb(10, 20, 30)')).toEqual([10, 20, 30]);
    expect(parseCssColor('rgb(10 20 30)')).toEqual([10, 20, 30]);
    expect(parseCssColor('rgba(10, 20, 30, 1)')).toEqual([10, 20, 30]);
    expect(parseCssColor('rgb(10 20 30 / 50%)')).toEqual([10, 20, 30]);
    expect(parseCssColor('color(srgb 1 0.5 0)')).toEqual([255, 127.5, 0]);
  });
  it('refuses what it cannot compute with', () => {
    expect(parseCssColor('')).toBeNull();
    expect(parseCssColor('rgba(0, 0, 0, 0)')).toBeNull();
    expect(parseCssColor('oklch(0.5 0.1 200)')).toBeNull();
    expect(parseCssColor('light-dark(red, blue)')).toBeNull();
  });
});

describe('contrast', () => {
  it('is 21:1 for black on white and 1:1 for identical colours', () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrast([9, 9, 9], [9, 9, 9])).toBe(1);
  });
});

describe('text colour of a retention cell', () => {
  // Light theme tokens (resolved): accent hsl(162 100% 15%) ~ rgb(0,77,50), surface ~ rgb(252,253,253), text ~ rgb(42,56,63), on-primary white.
  const accent: Rgb = [0, 77, 50], surface: Rgb = [252, 253, 253], text: Rgb = [42, 56, 63], onPrimary: Rgb = [255, 255, 255];
  const themed = [{ css: 'var(--text)', rgb: text }, { css: 'var(--on-primary)', rgb: onPrimary }];
  const rgbOf = (css: string): Rgb => (css === 'var(--text)' ? text : css === 'var(--on-primary)' ? onPrimary : css === '#000' ? [0, 0, 0] : [255, 255, 255]);
  const ratio = (a: number) => { const bg = mixSrgb(accent, surface, a); return contrast(bg, rgbOf(pickText(bg, themed))); };

  it('reaches 4.5:1 for every intensity the matrix can produce (10..90 %), including mid-tones', () => {
    for (let rate = 0; rate <= 1; rate += 0.01) {
      const a = intensity(rate, 1);
      expect(ratio(a), `intensity ${a}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('the old fixed rule (white above 55 %) did not: 55 % and 56 % both fall short with this accent', () => {
    const old = (a: number) => contrast(mixSrgb(accent, surface, a), a > 55 ? onPrimary : text);
    expect(old(55)).toBeLessThan(4.5);
    expect(old(56)).toBeLessThan(4.5);
    expect(ratio(55)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(56)).toBeGreaterThanOrEqual(4.5);
  });
  it('keeps the theme colours where they are readable, light text on dark cells and dark text on pale ones', () => {
    expect(pickText(mixSrgb(accent, surface, 90), themed)).toBe('var(--on-primary)');
    expect(pickText(mixSrgb(accent, surface, 10), themed)).toBe('var(--text)');
  });
  it('ties go to the first candidate', () => {
    expect(pickText([255, 255, 255], [{ css: 'a', rgb: [0, 0, 0] }, { css: 'b', rgb: [0, 0, 0] }])).toBe('a');
  });
});
