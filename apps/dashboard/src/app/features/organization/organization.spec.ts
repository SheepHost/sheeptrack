import { describe, expect, it } from 'vitest';
import { AuditEntry, Usage } from './organization.api';
import { filterAudit } from './organization-audit';
import { dailySeries, usagePercents } from './organization-usage';

describe('dailySeries', () => {
  const base = { period: '2026-10', usage: { events: 3, replay_sessions: 0, replay_bytes: 0, flag_evaluations: 0, projects: 1 }, limits: {} };
  it('plots one value per day, missing counters as 0, replay volume in GB', () => {
    const u = { ...base, daily: [{ day: '2026-10-01', events: 2, replay_bytes: 2 * 1024 ** 3 }, { day: '2026-10-02' }] } as Usage;
    expect(dailySeries(u, 'events')).toEqual({ labels: ['10-01', '10-02'], values: [2, 0] });
    expect(dailySeries(u, 'replay_bytes').values).toEqual([2, 0]);
  });
  it('tolerates a server that does not send `daily`', () => {
    expect(dailySeries(base as Usage, 'events')).toEqual({ labels: [], values: [] });
  });
});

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
