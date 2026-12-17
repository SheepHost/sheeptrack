import { Billing, QuotaAlert } from '../organization/organization.api';

const LIMIT: Record<QuotaAlert['metric'], 'events_per_month' | 'replay_sessions_per_month' | 'replay_bytes_per_month'> = {
  events: 'events_per_month', replay_sessions: 'replay_sessions_per_month', replay_bytes: 'replay_bytes_per_month',
};

export interface BannerLine { metric: QuotaAlert['metric']; level: 80 | 100; pct: number }

/** The server's alerts with their percentage (rounded down, so 79.6 % never shows as 80 %), quotas reached first. */
export function bannerAlerts(b: Billing | null | undefined): BannerLine[] {
  const out: BannerLine[] = [];
  for (const a of b?.alerts ?? []) {
    if (a.level !== 80 && a.level !== 100) continue;
    const limit = b?.limits?.[LIMIT[a.metric]], used = b?.usage?.[a.metric] ?? 0;
    const pct = typeof limit === 'number' && limit > 0 ? Math.floor((used * 100) / limit) : a.level;
    out.push({ metric: a.metric, level: a.level, pct: Math.max(pct, a.level === 100 ? 100 : 80) });
  }
  return out.sort((x, y) => y.level - x.level);
}

/** What the viewer hid: the same organization, month and alert levels. Any change shows the banner again. */
export function bannerKey(org: string, period: string, lines: BannerLine[]): string {
  const levels = lines.map((l) => l.metric + ':' + l.level).join(',');
  return `${org}|${period}|${levels}`;
}
