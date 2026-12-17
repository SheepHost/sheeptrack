import type { OrgLimits } from '../core/usage.service.js';
import { QUOTA_METRICS, type QuotaMetric } from './mail-text.js';

export const LIMIT_KEY: Record<QuotaMetric, 'events_per_month' | 'replay_sessions_per_month' | 'replay_bytes_per_month'> = {
  events: 'events_per_month', replay_sessions: 'replay_sessions_per_month', replay_bytes: 'replay_bytes_per_month',
};

/**
 * 100 once the usage is at or above the quota, 80 from 80 % of it, otherwise null. No quota (unlimited) or a quota of 0 gives null:
 * a quota of 0 means the plan never included that usage, there is nothing to warn about.
 */
export function alertLevel(used: number, limit: number | null | undefined): 80 | 100 | null {
  if (limit === undefined || limit === null || Number.isNaN(limit) || limit <= 0) return null;
  if (used >= limit) return 100;
  if (used * 5 >= limit * 4) return 80; // used / limit >= 0.8, in integers
  return null;
}

export interface QuotaAlert { metric: QuotaMetric; level: 80 | 100; used: number; limit: number }

/** The quotas at or above 80 %, in the order events, replay sessions, replay storage. */
export function quotaAlerts(usage: Partial<Record<string, number>>, limits: OrgLimits): QuotaAlert[] {
  const out: QuotaAlert[] = [];
  for (const metric of QUOTA_METRICS) {
    const limit = limits[LIMIT_KEY[metric]];
    const used = usage[metric] ?? 0;
    const level = alertLevel(used, limit);
    if (level) out.push({ metric, level, used, limit: limit! });
  }
  return out;
}

/** This month's usage of each organization from `operator_usage` rows: quota metrics above 0 only. */
export function usageByOrg(rows: { organization_id: string; metric: string; value: bigint }[]): Map<string, Record<string, number>> {
  const byOrg = new Map<string, Record<string, number>>();
  for (const r of rows) {
    if (!(QUOTA_METRICS as readonly string[]).includes(r.metric) || Number(r.value) <= 0) continue;
    const u = byOrg.get(r.organization_id) ?? {};
    u[r.metric] = Number(r.value);
    byOrg.set(r.organization_id, u);
  }
  return byOrg;
}
