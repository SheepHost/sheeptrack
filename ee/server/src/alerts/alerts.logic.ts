// Alert rules: what can be watched, when a value counts as a breach and how the windows are cut. Pure functions, no I/O (see alerts.test.ts).
import { createHmac } from 'node:crypto';

export const METRICS = ['event_count', 'pageviews', 'js_errors', 'unique_visitors', 'funnel_conversion'] as const;
export type Metric = (typeof METRICS)[number];
export const CONDITIONS = ['above', 'below', 'drop_pct', 'rise_pct'] as const;
export type Condition = (typeof CONDITIONS)[number];
export const WINDOWS = ['hour', 'day'] as const;
export type AlertWindow = (typeof WINDOWS)[number];
export const CHANNELS = ['email', 'slack', 'webhook'] as const;
export type Channel = (typeof CHANNELS)[number];

export const WINDOW_MS: Record<AlertWindow, number> = { hour: 3_600_000, day: 86_400_000 };
/** How often a rule is looked at: a rule over the last hour reacts within minutes, one over the last day does not need to. */
export const EVAL_EVERY_MS: Record<AlertWindow, number> = { hour: 5 * 60_000, day: 15 * 60_000 };
export const MAX_RULES_PER_PROJECT = 50;
export const MAX_EMAIL_RECIPIENTS = 20;
/** A notice some channel could not deliver is tried again at the next evaluations, this many times in all. */
export const MAX_DELIVERY_ATTEMPTS = 3;
export const EVENT_NAME_MAX = 200;
export const URL_TEXT_MAX = 300;
export const FUNNEL_MAX_STEPS = 10;

/** A value and the one of the window just before it (null when the rule does not compare, or there is nothing to compare with). */
export interface Measure { value: number | null; previous: number | null }

export const isPercentCondition = (c: Condition): boolean => c === 'drop_pct' || c === 'rise_pct';

/** Change from `previous` to `value`, in percent (-30 = a drop of 30 %). Null without a baseline: a previous value of 0 gives no percentage. */
export function changePct(value: number | null, previous: number | null): number | null {
  if (value === null || previous === null || Number.isNaN(previous) || previous <= 0) return null;
  return ((value - previous) / previous) * 100;
}

export interface Verdict { breached: boolean | null; changePct: number | null }

/**
 * Whether the value breaches the rule. `breached: null` = no verdict (no data, or nothing to compare with): the state of the rule is left alone,
 * so a missing baseline never fires an alert and never reports a recovery.
 */
export function verdict(condition: Condition, threshold: number, m: Measure): Verdict {
  const change = changePct(m.value, m.previous);
  if (m.value === null) return { breached: null, changePct: change };
  switch (condition) {
    case 'above': return { breached: m.value > threshold, changePct: change };
    case 'below': return { breached: m.value < threshold, changePct: change };
    case 'drop_pct': return { breached: change === null ? null : change <= -threshold, changePct: change };
    case 'rise_pct': return { breached: change === null ? null : change >= threshold, changePct: change };
  }
}

/**
 * The period a value is measured over, ending at `now`: the last hour or the last day. A funnel is measured on the people who *entered* it in the window
 * that ended one window ago: they had a whole window to finish, and so did those of the window before, so the two are comparable (a window cut at "now"
 * always looks worse than the one before it, whose people have had more time).
 */
export function windowBounds(metric: Metric, window: AlertWindow, now: Date): { from: Date; to: Date } {
  const span = WINDOW_MS[window];
  const to = new Date(now.getTime() - (metric === 'funnel_conversion' ? span : 0));
  return { from: new Date(to.getTime() - span), to };
}

/** Conversion window of an alert funnel: the one of the saved funnel, never longer than the alert window (so that the people measured can have finished). */
export const funnelWindowSeconds = (saved: number | undefined, window: AlertWindow): number =>
  Math.max(1, Math.min(saved ?? 14 * 86_400, WINDOW_MS[window] / 1000));

export interface Definition {
  metric: Metric;
  eventName?: string | null;
  urlContains?: string | null;
  environment?: string | null;
  funnel?: unknown;
  condition: Condition;
  threshold: number;
  window: AlertWindow;
}

/** Why a threshold cannot be used with this metric and condition, or null. */
export function thresholdError(d: Pick<Definition, 'metric' | 'condition' | 'threshold'>): string | null {
  const t = d.threshold;
  if (!Number.isFinite(t)) return 'The threshold must be a number';
  if (d.condition === 'drop_pct') return t > 0 && t <= 100 ? null : 'A drop is between 0 and 100 %';
  if (d.condition === 'rise_pct') return t > 0 && t <= 100_000 ? null : 'A rise is above 0 % and at most 100000 %';
  if (d.metric === 'funnel_conversion') return t >= 0 && t <= 100 ? null : 'A conversion rate is between 0 and 100 %';
  return t >= 0 && t <= 1e12 ? null : 'The threshold must be between 0 and 1000000000000';
}

/** HMAC-SHA256 header value of a webhook: `t=<unix seconds>,v1=<hex>` over `<t>.<raw body>` (the receiver recomputes it, and refuses an old `t`). */
export function signature(secret: string, timestamp: number, body: string): string {
  const signed = `${timestamp}.${body}`;
  const hex = createHmac('sha256', secret).update(signed).digest('hex');
  return `t=${timestamp},v1=${hex}`;
}

/** Host of a URL for display (never the path, which can hold the secret of a Slack or webhook address). */
export function hostHint(url: string): string {
  try { return new URL(url).host; } catch { return ''; }
}

/** Short reason code of a failed delivery, from the error of the HTTP call. The remote answer is never kept. */
export function classifyDeliveryError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (/not public|not allowed to|invalid url|must use https/i.test(m)) return 'blocked_address';
  if (/cannot resolve|ENOTFOUND|EAI_AGAIN/i.test(m) || (e as { cause?: { code?: string } } | undefined)?.cause?.code === 'ENOTFOUND') return 'unresolved';
  if (/redirects are not allowed/i.test(m)) return 'redirect';
  if (/timed out|timeout|aborted/i.test(m)) return 'timeout';
  if (/exceeds/i.test(m)) return 'response_too_large';
  return 'network';
}
