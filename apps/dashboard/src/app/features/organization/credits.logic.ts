import { CreditsView, LedgerEntry } from './organization.api';

export type CreditStateKey = 'unavailable' | 'off' | 'empty' | 'low' | 'on';

/** What the badge says: not on this plan, switched off, used up (0 or below), low (under 20 % of the last pack), or on. */
export function creditState(v: CreditsView | null | undefined): { key: CreditStateKey; tone: 'neutral' | 'danger' | 'warning' | 'success' } {
  if (!v || !v.available) return { key: 'unavailable', tone: 'neutral' };
  if (!v.enabled) return { key: 'off', tone: 'neutral' };
  if (v.balance <= 0) return { key: 'empty', tone: 'danger' };
  if (v.lastPackPoints && v.balance * 5 < v.lastPackPoints) return { key: 'low', tone: 'warning' };
  return { key: 'on', tone: 'success' };
}

type T = (key: string, params?: Record<string, string | number>) => string;
type N = (n: number, digits?: number) => string;

/** The short explanation of a history row: the quotas a usage debit covers, the pack bought, the operator's reason. */
export function ledgerDetail(e: LedgerEntry, t: T, n: N): string {
  const d = e.details ?? {};
  if (e.kind === 'usage') {
    const parts: string[] = [];
    if (d.events) parts.push(t('credits.detail.events', { n: n(d.events.amount) }));
    if (d.replay_sessions) parts.push(t('credits.detail.sessions', { n: n(d.replay_sessions.amount) }));
    if (d.replay_bytes) parts.push(t('credits.detail.storage', { n: n(Math.round(d.replay_bytes.amount / 1024 ** 2)) }));
    return [...parts, e.period ?? ''].filter(Boolean).join(' · ');
  }
  if (e.kind === 'grant') return d.reason ?? '';
  return '';
}
