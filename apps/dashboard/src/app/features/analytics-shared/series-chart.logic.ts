/** Pure geometry of the series chart (no DOM), so its edge cases are unit tested. A missing value is NaN: the line breaks there. */

/** Round step so axes read 0, 50, 100... */
export function niceStep(max: number, intervals = 4): number {
  if (!(max > 0)) return 1;
  const raw = max / intervals, p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}

/** A value from the server (number, null for an empty bucket) as a plotted number: NaN when there is nothing to plot. */
export const plotted = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

/** Axis of the values: always contains 0, extends below it for negative values, ticks on multiples of `step`. NaN values are ignored. */
export function niceDomain(values: readonly number[], intervals = 4): { lo: number; hi: number; step: number } {
  let min = 0, max = 0;
  for (const v of values) if (Number.isFinite(v)) { if (v < min) min = v; if (v > max) max = v; }
  const step = niceStep(max - min, intervals);
  const lo = min < 0 ? Math.floor(min / step) * step : 0;
  let hi = Math.ceil(max / step) * step;
  if (hi <= lo) hi = lo + step;
  return { lo, hi, step };
}

/** Tick values of a domain, rounded so that 0.1 steps do not print as 0.30000000000000004. */
export function domainTicks(d: { lo: number; hi: number; step: number }): number[] {
  const n = Math.round((d.hi - d.lo) / d.step);
  return Array.from({ length: n + 1 }, (_, k) => Math.round((d.lo + k * d.step) * 1e9) / 1e9);
}

/** Linear resample of `a` onto `n` points (for interpolating between periods with different lengths). A gap (NaN) stays a gap. */
export function resample(a: number[], n: number): number[] {
  if (!a.length) return new Array(n).fill(0);
  if (a.length === 1 || n === 1) return new Array(n).fill(a[0]);
  return Array.from({ length: n }, (_, j) => {
    const x = (j * (a.length - 1)) / (n - 1), i = Math.floor(x), f = x - i;
    return a[i] + ((a[Math.min(i + 1, a.length - 1)] - a[i]) * f);
  });
}

/** Tween between two plotted values; a gap on either side jumps to the target (NaN would otherwise last until the end of the tween). */
export const lerp = (from: number, to: number, e: number): number => (Number.isNaN(from) || Number.isNaN(to) ? to : from + (to - from) * e);

export interface Point { x: number; y: number }
/** Runs of consecutive plotted points: a gap ends a run, so the line is not drawn through (or down to zero over) an empty bucket. */
export function runs(xs: readonly number[], ys: readonly number[]): Point[][] {
  const out: Point[][] = [];
  let cur: Point[] = [];
  ys.forEach((y, i) => {
    if (Number.isNaN(y)) { if (cur.length) out.push(cur); cur = []; } else cur.push({ x: xs[i], y });
  });
  if (cur.length) out.push(cur);
  return out;
}
/** SVG path of the lines of `runs` (a one-point run draws nothing: see `lonePoints`). */
export const linePath = (rs: Point[][]): string => rs.map((r) => r.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')).join('');
/**
 * One run as a monotone cubic curve (Fritsch-Carlson): smooth, but it never overshoots the data, so a curve between two equal
 * values stays flat and the line never leaves the [min, max] of its points. Two points give a straight segment; one gives a bare move.
 */
export function monotone(r: readonly Point[]): string {
  const n = r.length, f = (v: number) => v.toFixed(1);
  if (!n) return '';
  let s = `M${f(r[0].x)} ${f(r[0].y)}`;
  if (n === 1) return s;
  if (n === 2) return `${s}L${f(r[1].x)} ${f(r[1].y)}`;
  const d: number[] = [], m: number[] = new Array<number>(n);
  for (let i = 0; i < n - 1; i++) d.push((r[i + 1].y - r[i].y) / (r[i + 1].x - r[i].x || 1));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  for (let i = 0; i < n - 1; i++) {
    const dx = (r[i + 1].x - r[i].x) / 3;
    s += `C${f(r[i].x + dx)} ${f(r[i].y + m[i] * dx)} ${f(r[i + 1].x - dx)} ${f(r[i + 1].y - m[i + 1] * dx)} ${f(r[i + 1].x)} ${f(r[i + 1].y)}`;
  }
  return s;
}
/** `linePath` drawn with monotone curves. */
export const smoothPath = (rs: Point[][]): string => rs.map(monotone).join('');
/** SVG path of the area between the runs and the baseline `base` (curved like `smoothPath` when `smooth`). */
export const areaPath = (rs: Point[][], base: number, smooth = false): string =>
  rs.filter((r) => r.length > 1).map((r) => `${smooth ? monotone(r) : r.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join('')}L${r[r.length - 1].x.toFixed(1)} ${base.toFixed(1)}L${r[0].x.toFixed(1)} ${base.toFixed(1)}Z`).join('');
/** Points with no neighbour: a line cannot show them, so they are drawn as dots. */
export const lonePoints = (rs: Point[][]): Point[] => rs.filter((r) => r.length === 1).map((r) => r[0]);

/** Bar from the zero line `base` to the value at `y`: up (rounded top) or down (rounded bottom); empty when it has no height. */
export function barPath(x: number, y: number, w: number, base: number, r = 4): string {
  const h = Math.abs(base - y);
  if (!(h > 0) || !(w > 0)) return '';
  const rr = Math.min(r, h, w / 2);
  if (y > base) return `M${x} ${base}V${y - rr}Q${x} ${y} ${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y - rr}V${base}Z`;
  return `M${x} ${base}V${y + rr}Q${x} ${y} ${x + rr} ${y}H${x + w - rr}Q${x + w} ${y} ${x + w} ${y + rr}V${base}Z`;
}

/** x of point `i` among `n`: a lone point sits in the middle of the plot, not against the axis. */
export function pointX(i: number, n: number, left: number, width: number, band: boolean): number {
  if (band) return left + ((i + 0.5) / n) * width;
  return left + (n < 2 ? width / 2 : (i / (n - 1)) * width);
}

/** Where an axis label goes: centred under its point, or held at the edge of the chart when half of it would stick out (about 6.5px a character at 12px). */
export function edgeLabel(x: number, text: string, width: number): { x: number; anchor: 'start' | 'middle' | 'end' } {
  const half = text.length * 3.25;
  if (x + half > width) return { x: width, anchor: 'end' };
  return x - half < 0 ? { x: 0, anchor: 'start' } : { x, anchor: 'middle' };
}

const NOTE_CHARS = 30, NOTE_CHAR_PX = 6.5, NOTE_GAP = 8;
/**
 * Where the text of each note is written, next to its flag: on the right, else on the left, cut at 30 characters. A note without room
 * (a neighbour, the edge of a narrow chart) gets none: its text is still in the tooltip.
 */
export function noteLabels(notes: readonly { x: number; text: string }[], left: number, right: number): { x: number; anchor: 'start' | 'end'; text: string }[] {
  const sorted = [...notes].sort((a, b) => a.x - b.x), out: { x: number; anchor: 'start' | 'end'; text: string }[] = [];
  let taken = left; // everything up to here holds a flag or a text already
  sorted.forEach((n, i) => {
    const chars = Array.from(n.text.trim()), text = chars.length > NOTE_CHARS ? chars.slice(0, NOTE_CHARS - 1).join('').trimEnd() + '…' : chars.join('');
    const w = Array.from(text).length * NOTE_CHAR_PX + NOTE_GAP, next = sorted[i + 1]?.x ?? right;
    if (text && n.x + w <= Math.min(next, right)) { out.push({ x: n.x + NOTE_GAP, anchor: 'start', text }); taken = n.x + w; }
    else { if (text && n.x - w >= taken) out.push({ x: n.x - NOTE_GAP, anchor: 'end', text }); taken = Math.max(taken, n.x); }
  });
  return out;
}
