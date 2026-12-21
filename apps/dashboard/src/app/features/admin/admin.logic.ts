import { HttpErrorResponse } from '@angular/common/http';
import type { Params } from '@angular/router';
import { moneyText, parseMoney } from '../organization/billing.logic';
import type { AdminLimits, AdminUsage, OrgListQuery, OrgSort } from './admin.api';

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const SORTS: OrgSort[] = ['name', 'createdAt', 'status', 'billingStatus', 'plan', 'members', 'projects'];
export const BILLING_STATUSES = ['none', 'active', 'trialing', 'past_due', 'canceled', 'incomplete', 'unpaid'] as const;
export const DEFAULT_QUERY: OrgListQuery = { q: '', sort: 'createdAt', dir: 'desc', page: 1, pageSize: 25, status: '', planId: '', billingStatus: '' };

const int = (v: unknown, min: number, max: number, def: number): number => {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : Number.NaN;
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : def;
};

/** The list state kept in the address: a reload, a shared link or the Back button land on the same view. Anything unknown falls back to the default. */
export function queryFromParams(p: Params): OrgListQuery {
  const one = (k: string): string => (typeof p[k] === 'string' ? (p[k] as string) : '');
  const sort = one('sort') as OrgSort;
  const sorted = SORTS.includes(sort);
  return {
    q: one('q').slice(0, 100),
    sort: sorted ? sort : DEFAULT_QUERY.sort,
    dir: one('dir') === 'asc' ? 'asc' : one('dir') === 'desc' ? 'desc' : sorted && sort !== 'createdAt' ? 'asc' : DEFAULT_QUERY.dir,
    page: int(p['page'], 1, 1_000_000, 1),
    pageSize: (PAGE_SIZES as readonly number[]).includes(Number(p['pageSize'])) ? Number(p['pageSize']) : DEFAULT_QUERY.pageSize,
    status: ['active', 'suspended', 'deleting'].includes(one('status')) ? one('status') : '',
    planId: /^(none|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.test(one('planId')) ? one('planId') : '',
    billingStatus: (BILLING_STATUSES as readonly string[]).includes(one('billingStatus')) ? one('billingStatus') : '',
  };
}

/** Only what differs from the default goes in the address. */
export function paramsFromQuery(q: OrgListQuery): Params {
  const out: Params = {};
  for (const k of ['q', 'status', 'planId', 'billingStatus'] as const) out[k] = q[k] || null;
  out['sort'] = q.sort === DEFAULT_QUERY.sort ? null : q.sort;
  out['dir'] = q.dir === (q.sort === 'createdAt' ? 'desc' : 'asc') ? null : q.dir;
  out['page'] = q.page === 1 ? null : q.page;
  out['pageSize'] = q.pageSize === DEFAULT_QUERY.pageSize ? null : q.pageSize;
  return out;
}

export const pageCount = (total: number, pageSize: number): number => Math.max(1, Math.ceil(total / pageSize));

/** Rows shown "from–to of total"; both 0 on an empty list. */
export function rangeOf(page: number, pageSize: number, total: number, shown: number): { from: number; to: number } {
  return shown === 0 ? { from: 0, to: 0 } : { from: (page - 1) * pageSize + 1, to: (page - 1) * pageSize + shown };
}

export type Tone = 'ok' | 'warn' | 'danger';
export interface UsageLine { key: keyof AdminUsage; used: number; limit: number | null; pct: number | null; tone: Tone }
const LIMIT_OF: Record<keyof AdminUsage, keyof AdminLimits> = { events: 'events_per_month', replay_sessions: 'replay_sessions_per_month', replay_bytes: 'replay_bytes_per_month' };

/** Usage of the month against the limits: past 100 % the bar stops at 100 but the figure stays true; a limit of 0 is "blocked", not "no limit". */
export function usageLines(usage: AdminUsage, limits: AdminLimits): UsageLine[] {
  return (Object.keys(LIMIT_OF) as (keyof AdminUsage)[]).map((key) => {
    const raw = limits[LIMIT_OF[key]];
    const limit = typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null;
    const used = Number.isFinite(usage[key]) ? usage[key] : 0;
    const ratio = limit === null ? null : limit === 0 ? (used > 0 ? Infinity : 0) : used / limit;
    return { key, used, limit, pct: ratio === null ? null : Math.min(100, Math.round(ratio * 100)), tone: ratio === null ? 'ok' : ratio >= 1 ? 'danger' : ratio >= 0.8 ? 'warn' : 'ok' };
  });
}

/** Plan limit field: empty = unlimited (null), otherwise a whole number >= 0. `undefined` = invalid. */
export function parseLimit(text: string): number | null | undefined {
  const s = text.trim();
  if (s === '') return null;
  if (!/^\d{1,15}$/.test(s)) return undefined;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : undefined;
}

/** Display price of a plan in major units ("19.99") to the smallest unit of the currency. Empty = no price (null); invalid = undefined. */
export const parsePrice = (text: string, currency: string): number | null | undefined => (text.trim() === '' ? null : parseMoney(text, currency) ?? undefined);

export const priceToText = (minor: number | null | undefined, currency: string): string => (minor == null ? '' : moneyText(minor, currency));

/** Stripe price id as the server wants it (`price_…`); empty = none, invalid = undefined. */
export function parsePriceId(text: string): string | null | undefined {
  const s = text.trim();
  if (s === '') return null;
  return /^price_\w+$/.test(s) ? s : undefined;
}

export interface ApiProblem { kind: 'offline' | 'denied' | 'missing' | 'conflict' | 'invalid' | 'server'; status: number; message: string; body: Record<string, unknown> }

/** What the server said, in one shape: a readable message is never an object dump or a stack. */
export function problemOf(e: unknown): ApiProblem {
  if (!(e instanceof HttpErrorResponse)) return { kind: 'server', status: 0, message: '', body: {} };
  const body = e.error && typeof e.error === 'object' ? (e.error as Record<string, unknown>) : {};
  const raw = body['message'];
  const message = Array.isArray(raw) ? raw.join(', ') : typeof raw === 'string' ? raw : '';
  const kind = e.status === 0 ? 'offline' : e.status === 401 || e.status === 403 ? 'denied' : e.status === 404 ? 'missing' : e.status === 409 ? 'conflict' : e.status === 400 ? 'invalid' : 'server';
  return { kind, status: e.status, message, body };
}

/** Dates the server sends: a missing or broken one never shows "Invalid Date". */
export const validDate = (d: string | null | undefined): boolean => !!d && !Number.isNaN(new Date(d).getTime());

/** Stripe's own dashboard only: the link comes from our server, and is shown only when it points there. */
export const isStripeUrl = (u: string | null | undefined): u is string => {
  try { const x = new URL(u ?? ''); return x.protocol === 'https:' && x.hostname === 'dashboard.stripe.com'; } catch { return false; }
};

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;
/** The value in the largest 1024-based unit that fits, and that unit as the language writes it ("Go" / "GB"); a negative or broken number reads as 0. */
export function byteParts(lang: string, bytes: number): { value: number; unit: string } {
  let v = Number.isFinite(bytes) && bytes > 0 ? bytes : 0, i = 0;
  while (v >= 1024 && i < BYTE_UNITS.length - 1) { v /= 1024; i++; }
  const value = i === 0 ? Math.round(v) : Math.round(v * 10) / 10;
  const unit = new Intl.NumberFormat(lang, { style: 'unit', unit: BYTE_UNITS[i], unitDisplay: 'short' }).formatToParts(value).find((p) => p.type === 'unit')?.value ?? '';
  return { value, unit };
}
/** "1,5 Go" / "1.5 GB". */
export function formatBytes(lang: string, bytes: number): string {
  const { value, unit } = byteParts(lang, bytes);
  return `${new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(value)}\u00a0${unit}`;
}

export const PLAN_LIMIT_KEYS = ['ingest_rps', 'events_per_month', 'replay_sessions_per_month', 'replay_bytes_per_month', 'projects'] as const;

/** Monthly AI summaries per organization, as typed by the operator: a whole number from 0 to 1,000,000 (spaces as thousand separators
 *  allowed; "1.5" or "1,000" are refused rather than guessed), undefined when the text is not one. */
export function parseAiCap(text: string): number | undefined {
  const s = text.replace(/\s/g, ''); // \s covers the no-break spaces Intl puts between thousands
  if (!/^\d{1,7}$/.test(s)) return undefined;
  const n = Number(s);
  return n <= 1_000_000 ? n : undefined;
}
