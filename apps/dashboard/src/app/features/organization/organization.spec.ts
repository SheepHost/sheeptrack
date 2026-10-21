import { describe, expect, it } from 'vitest';
import { AuditEntry, Usage } from './organization.api';
import { filterAudit } from './organization-audit';
import { usagePercents } from './organization-usage';

describe('usagePercents', () => {
  it('only reports metrics that have a limit', () => {
    const u = { period: '2026-10', usage: { events: 250, replay_sessions: 5, replay_bytes: 0, flag_evaluations: 9, projects: 1 }, limits: { events_per_month: 1000 } } as Usage;
    expect(usagePercents(u)).toEqual([{ key: 'events', pct: 25 }]);
  });
});

describe('filterAudit', () => {
  const rows = [
    { id: '1', actor: 'user:a', action: 'member.role', target: 'u2', metadata: { to: 'admin' }, ts: '' },
    { id: '2', actor: 'api_key:k', action: 'project.update', target: 'p1', metadata: {}, ts: '' },
  ] as AuditEntry[];
  it('filters by action and free text', () => {
    expect(filterAudit(rows, 'member.role', '')).toHaveLength(1);
    expect(filterAudit(rows, '', 'API_KEY')).toHaveLength(1);
    expect(filterAudit(rows, '', 'admin')[0].id).toBe('1');
  });
});
