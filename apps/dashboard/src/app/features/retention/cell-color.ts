/** WCAG contrast helpers to pick the text colour of a heatmap cell from the colour it is actually painted with. */
export type Rgb = readonly [number, number, number];

/** `rgb(…)` / `rgba(…)` (commas or spaces) and `color(srgb r g b)` as returned by getComputedStyle; null for anything else or transparent. */
export function parseCssColor(css: string): Rgb | null {
  const s = css.trim().toLowerCase();
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(s);
  let c: number[] | null = null, alpha = '1';
  if (m) { c = [+m[1], +m[2], +m[3]]; alpha = m[4] ?? '1'; }
  else {
    const k = /^color\(\s*srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(s);
    if (k) { c = [+k[1] * 255, +k[2] * 255, +k[3] * 255]; alpha = k[4] ?? '1'; }
  }
  if (!c || c.some((x) => !Number.isFinite(x))) return null;
  const a = alpha.endsWith('%') ? Number.parseFloat(alpha) / 100 : Number.parseFloat(alpha);
  if (!(a > 0)) return null; // fully transparent: not a colour to compute with
  return [c[0], c[1], c[2]].map((x) => Math.min(255, Math.max(0, x))) as unknown as Rgb;
}

/** `color-mix(in srgb, a pctA%, b)`. */
export const mixSrgb = (a: Rgb, b: Rgb, pctA: number): Rgb => {
  const t = Math.min(100, Math.max(0, pctA)) / 100;
  return [a[0] * t + b[0] * (1 - t), a[1] * t + b[1] * (1 - t), a[2] * t + b[2] * (1 - t)];
};

export function luminance([r, g, b]: Rgb): number {
  const l = (v: number) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * l(r) + 0.7152 * l(g) + 0.0722 * l(b);
}

export function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export interface TextChoice { css: string; rgb: Rgb }
const AA = 4.5;

/**
 * Text colour for `bg`: the more readable of the theme's own colours, unless even that stays under 4.5:1 (mid-tones, where neither the
 * theme text nor its on-primary reaches it): then pure black or white, whichever reads better there. Ties go to the earlier candidate.
 */
export function pickText(bg: Rgb, themed: readonly TextChoice[]): string {
  const best = (list: readonly TextChoice[]) => list.reduce((b, c) => (contrast(bg, c.rgb) > contrast(bg, b.rgb) ? c : b));
  const t = best(themed);
  if (contrast(bg, t.rgb) >= AA) return t.css;
  return best([{ css: '#000', rgb: [0, 0, 0] }, { css: '#fff', rgb: [255, 255, 255] }]).css;
}
