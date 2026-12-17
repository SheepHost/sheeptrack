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

describe('text colour of a retention cell, Fusion tokens', () => {
  // styles/tokens.css, retention page (--accent = --primary): light #007C80 on --surface #F5F5F7, text #000, on-primary #FFF;
  // dark #3ED6D0 on --surface #111112, text #FFF, on-primary #000.
  const themes: Record<'light' | 'dark', { accent: Rgb; surface: Rgb; text: Rgb; onPrimary: Rgb }> = {
    light: { accent: [0, 124, 128], surface: [245, 245, 247], text: [0, 0, 0], onPrimary: [255, 255, 255] },
    dark: { accent: [62, 214, 208], surface: [17, 17, 18], text: [255, 255, 255], onPrimary: [0, 0, 0] },
  };
  for (const [name, th] of Object.entries(themes)) {
    const themed = [{ css: 'var(--text)', rgb: th.text }, { css: 'var(--on-primary)', rgb: th.onPrimary }];
    const rgbOf = (css: string): Rgb => (css === 'var(--text)' ? th.text : css === 'var(--on-primary)' ? th.onPrimary : css === '#000' ? [0, 0, 0] : [255, 255, 255]);
    it(`${name}: reaches 4.5:1 for every intensity the matrix can produce (10..90 %)`, () => {
      for (let rate = 0; rate <= 1; rate += 0.01) {
        const a = intensity(rate, 1), bg = mixSrgb(th.accent, th.surface, a);
        expect(contrast(bg, rgbOf(pickText(bg, themed))), `intensity ${a}`).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
  it('light: black text reads on every cell, even the strongest teal', () => {
    const themed = [{ css: 'var(--text)', rgb: themes.light.text }, { css: 'var(--on-primary)', rgb: themes.light.onPrimary }];
    expect(pickText(mixSrgb(themes.light.accent, themes.light.surface, 10), themed)).toBe('var(--text)');
    expect(pickText(mixSrgb(themes.light.accent, themes.light.surface, 90), themed)).toBe('var(--text)');
  });
  it('dark: white text on the pale cells, black once the teal dominates', () => {
    const themed = [{ css: 'var(--text)', rgb: themes.dark.text }, { css: 'var(--on-primary)', rgb: themes.dark.onPrimary }];
    expect(pickText(mixSrgb(themes.dark.accent, themes.dark.surface, 10), themed)).toBe('var(--text)');
    expect(pickText(mixSrgb(themes.dark.accent, themes.dark.surface, 90), themed)).toBe('var(--on-primary)');
  });
});

// The two blocks below keep the former green palette on purpose: its mid-tones defeated a fixed threshold, which is what pickText fixes.
describe('text colour of a retention cell', () => {
  // Former light tokens (resolved): accent hsl(162 100% 15%) ~ rgb(0,77,50), surface ~ rgb(252,253,253), text ~ rgb(42,56,63), on-primary white.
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

describe('text colour of a retention cell, dark theme', () => {
  // Former dark tokens, resolved by Chrome from the earlier styles/tokens.css: series-1 hsl(162 65% 42%), surface hsl(170 10% 15%), text hsl(200 15% 93%), on-primary hsl(200 30% 8%).
  const accent: Rgb = [37, 177, 135], surface: Rgb = [34, 42, 41], text: Rgb = [234, 238, 240], onPrimary: Rgb = [14, 22, 27];
  const themed = [{ css: 'var(--text)', rgb: text }, { css: 'var(--on-primary)', rgb: onPrimary }];
  const rgbOf = (css: string): Rgb => (css === 'var(--text)' ? text : css === 'var(--on-primary)' ? onPrimary : css === '#000' ? [0, 0, 0] : [255, 255, 255]);
  const ratio = (a: number) => { const bg = mixSrgb(accent, surface, a); return contrast(bg, rgbOf(pickText(bg, themed))); };

  it('reaches 4.5:1 for every intensity the matrix can produce (10..90 %)', () => {
    for (let rate = 0; rate <= 1; rate += 0.01) {
      const a = intensity(rate, 1);
      expect(ratio(a), `intensity ${a}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('is the reverse of the light theme: light text on the dark (pale-accent) cells, dark text once the accent dominates', () => {
    expect(pickText(mixSrgb(accent, surface, 10), themed)).toBe('var(--text)');
    expect(pickText(mixSrgb(accent, surface, 90), themed)).toBe('var(--on-primary)');
  });
  it('the old fixed rule (white above 55 %) fails in the dark theme: the cells it painted white were bright green', () => {
    const old = (a: number) => contrast(mixSrgb(accent, surface, a), a > 55 ? [255, 255, 255] : text);
    expect(Math.min(old(60), old(70), old(90))).toBeLessThan(4.5);
    expect(ratio(60)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(90)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('parseCssColor on real getComputedStyle output', () => {
  // Strings captured from Chrome (headless, `getComputedStyle(el).color` of a span whose `color` is the left-hand value). jsdom does not normalise
  // colours (it returns the declared text), so these cannot come from the test environment itself. The two #007c80 rows are computed
  // in Chrome's format (hex -> rgb(), color-mix -> color(srgb …) with 6 significant digits), not captured.
  const chrome: [string, string, readonly number[] | null][] = [
    ['light-dark(hsl(162 100% 15%), …) in a light scheme', 'rgb(0, 77, 54)', [0, 77, 54]],
    ['hsl(0 0% 100%)', 'rgb(255, 255, 255)', [255, 255, 255]],
    ['hsl(162 65% 42%)', 'rgb(37, 177, 135)', [37, 177, 135]],
    ['hsl(200 30% 8%)', 'rgb(14, 22, 27)', [14, 22, 27]],
    ['#007c80 (light accent)', 'rgb(0, 124, 128)', [0, 124, 128]],
    ['rgb(0 0 0 / 50%)', 'rgba(0, 0, 0, 0.5)', [0, 0, 0]],
    ['color-mix(in srgb, #007c80 40%, white)', 'color(srgb 0.6 0.79451 0.800784)', [153, 202.6, 204.2]],
    ['transparent', 'rgba(0, 0, 0, 0)', null],
    ['oklch(0.5 0.1 200)', 'oklch(0.5 0.1 200)', null],
  ];
  for (const [what, computed, expected] of chrome) {
    it(`${what} -> ${computed}`, () => {
      const got = parseCssColor(computed);
      if (expected === null) expect(got).toBeNull();
      else { expect(got).not.toBeNull(); got!.forEach((c, i) => expect(c).toBeCloseTo(expected[i], 0)); }
    });
  }
  it('what jsdom returns for an element does parse when the colour is written as rgb()', () => {
    const el = document.createElement('span');
    el.style.color = 'rgb(42, 56, 63)';
    document.body.appendChild(el);
    try { expect(parseCssColor(getComputedStyle(el).color)).toEqual([42, 56, 63]); } finally { el.remove(); }
  });
});
