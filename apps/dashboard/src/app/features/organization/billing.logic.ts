import { BillingCatalog, BillingSelection, Limits, UsageCounters } from './organization.api';

export const MAX_PAID_PROJECTS = 100;
export const GB = 1024 ** 3;

/** Digits after the decimal point for a currency (2 for EUR, 0 for JPY). Unknown code: 2. */
export function minorDigits(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}

/** Formats an amount in the smallest unit; never hard-codes a currency. An invalid code falls back to "12.50 XYZ" instead of throwing. */
export function formatMoney(lang: string, currency: string, minor: number): string {
  const d = minorDigits(currency);
  const value = minor / 10 ** d;
  try { return new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(value); }
  catch { return `${value.toFixed(d)} ${currency}`; }
}

/** An integer between 0 and the maximum; anything else (empty, NaN, negative, 2.7) is corrected. */
export function clampProjects(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(MAX_PAID_PROJECTS, Math.max(0, n)) : 0;
}

export interface Quote {
  /** Monthly total in the smallest unit; null when something selected has no price in this currency. */
  total: number | null;
  projectsAmount: number | null;
  /** Keys of the selected items without a price in the currency ('project' or a module key). */
  missing: string[];
}

export function quote(catalog: BillingCatalog, sel: BillingSelection): Quote {
  const missing: string[] = [];
  const unit = catalog.project.prices[sel.currency]?.unitAmount;
  let projectsAmount: number | null = 0;
  if (sel.paidProjects > 0) {
    if (unit == null) { missing.push('project'); projectsAmount = null; } else projectsAmount = unit * sel.paidProjects;
  }
  let total = projectsAmount;
  for (const key of sel.modules) {
    const m = catalog.modules.find((x) => x.key === key);
    const price = m?.prices[sel.currency]?.unitAmount;
    if (price == null) { missing.push(key); total = null; } else if (total != null) total += price;
  }
  return { total, projectsAmount, missing };
}

export function sameSelection(a: BillingSelection, b: BillingSelection): boolean {
  return a.currency === b.currency && a.paidProjects === b.paidProjects && a.modules.length === b.modules.length && [...a.modules].sort().join() === [...b.modules].sort().join();
}

export interface UsageRow { key: 'events' | 'replay_sessions' | 'replay_bytes'; used: number; limit: number | null; pct: number | null; tone: 'ok' | 'warn' | 'danger' }
const ROWS: { key: UsageRow['key']; limit: keyof Limits }[] = [
  { key: 'events', limit: 'events_per_month' }, { key: 'replay_sessions', limit: 'replay_sessions_per_month' }, { key: 'replay_bytes', limit: 'replay_bytes_per_month' },
];

/** Usage against the limits: no limit means no bar (pct null). The bar is capped at 100 %. */
export function usageRows(usage: Partial<UsageCounters> | undefined, limits: Limits | undefined): UsageRow[] {
  return ROWS.map(({ key, limit }) => {
    const used = Math.max(0, Number(usage?.[key]) || 0);
    const lim = limits?.[limit];
    const limitN = typeof lim === 'number' && lim >= 0 ? lim : null;
    const pct = limitN == null ? null : limitN === 0 ? (used > 0 ? 100 : 0) : Math.min(100, (used / limitN) * 100);
    return { key, used, limit: limitN, pct, tone: pct == null ? 'ok' : pct >= 100 ? 'danger' : pct >= 80 ? 'warn' : 'ok' };
  });
}
