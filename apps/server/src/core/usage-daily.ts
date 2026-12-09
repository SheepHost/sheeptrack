import type { PrismaService, Tx } from './prisma.service.js';

type Row = { d: string; n: bigint | null };

export const DAY_MS = 86_400_000;
export const dayKey = (d: Date) => d.toISOString().slice(0, 10);
export const utcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
export const monthStart = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));

/** Metrics derived from stored data; flag_evaluations is counted live by UsageService instead. */
export const ROLLED_METRICS = ['events', 'replay_sessions', 'replay_bytes', 'projects'] as const;
export type RolledMetric = (typeof ROLLED_METRICS)[number];
export type DayCounts = Record<RolledMetric, number>;

/**
 * Counters per UTC day for [from, to) (both at UTC midnight), computed from stored data. A replay session counts on the day of its first
 * chunk, and only when no chunk is older than `from`. Only days with data are returned.
 */
export async function computeDays(tx: Tx, orgId: string, from: Date, to: Date): Promise<Map<string, DayCounts>> {
  const [events, sessions, bytes, projects] = [
    await tx.$queryRaw<Row[]>`SELECT to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS n FROM events WHERE organization_id = ${orgId}::uuid AND received_at >= ${from} AND received_at < ${to} GROUP BY 1`,
    // replay_chunks has no index starting with organization_id (primary key (project_id, session_id, seq), indexes (project_id, created_at) and
    // (project_id, s3_key)), so the `project_id IN (the organization's projects)` predicate lets (project_id, created_at) serve the range;
    // organization_id stays for row-level security. Sessions with an earlier chunk are skipped by a primary-key prefix lookup.
    await tx.$queryRaw<Row[]>`SELECT to_char(s.m AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS n FROM (
      SELECT project_id, session_id, min(created_at) AS m FROM replay_chunks
      WHERE organization_id = ${orgId}::uuid AND project_id IN (SELECT id FROM projects WHERE organization_id = ${orgId}::uuid)
        AND created_at >= ${from} AND created_at < ${to} GROUP BY project_id, session_id) s
      WHERE NOT EXISTS (SELECT 1 FROM replay_chunks o WHERE o.organization_id = ${orgId}::uuid AND o.project_id = s.project_id AND o.session_id = s.session_id AND o.created_at < ${from})
      GROUP BY 1`,
    await tx.$queryRaw<Row[]>`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, sum(bytes) AS n FROM replay_chunks WHERE organization_id = ${orgId}::uuid AND project_id IN (SELECT id FROM projects WHERE organization_id = ${orgId}::uuid) AND created_at >= ${from} AND created_at < ${to} GROUP BY 1`,
    await tx.$queryRaw<Row[]>`SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS d, count(*) AS n FROM projects WHERE organization_id = ${orgId}::uuid AND created_at >= ${from} AND created_at < ${to} GROUP BY 1`,
  ];
  const out = new Map<string, DayCounts>();
  const put = (rows: Row[], metric: RolledMetric) => {
    for (const r of rows) {
      const c = out.get(r.d) ?? { events: 0, replay_sessions: 0, replay_bytes: 0, projects: 0 };
      c[metric] = Number(r.n ?? 0);
      out.set(r.d, c);
    }
  };
  put(events, 'events'); put(sessions, 'replay_sessions'); put(bytes, 'replay_bytes'); put(projects, 'projects');
  return out;
}

/** First UTC day of the current month not yet rolled up for this organization (the whole month when it never was). */
export async function firstOpenDay(tx: Tx, orgId: string, now: Date): Promise<Date> {
  const first = monthStart(now);
  const state = await tx.orgMeteringState.findUnique({ where: { organizationId: orgId } });
  if (!state) return first;
  const next = new Date(state.rolledThrough.getTime() + DAY_MS);
  return next.getTime() > first.getTime() ? next : first;
}

/**
 * Daily series of the current UTC month up to today: stored rollup rows for the closed days, live computation only for the days the
 * nightly metering has not covered yet (today, or the whole month before its first run).
 */
export async function dailySeries(prisma: PrismaService, orgId: string, now = new Date()) {
  const first = monthStart(now);
  const today = utcDay(now);
  const end = new Date(today.getTime() + DAY_MS);
  const { open, rows, live } = await prisma.withOrg(orgId, async (tx) => {
    const open = await firstOpenDay(tx, orgId, now);
    return {
      open,
      rows: await tx.orgUsageDaily.findMany({ where: { organizationId: orgId, day: { gte: first, lt: end } } }),
      live: open.getTime() < end.getTime() ? await computeDays(tx, orgId, open, end) : new Map<string, DayCounts>(),
    };
  });
  const byDay = new Map<string, Record<string, number>>();
  for (const r of rows) {
    const k = dayKey(r.day);
    if (r.metric !== 'flag_evaluations' && r.day.getTime() >= open.getTime()) continue; // a rollup row of a day the live query covers
    byDay.set(k, { ...(byDay.get(k) ?? {}), [r.metric]: Number(r.value) });
  }
  const daily = [];
  for (let t = first.getTime(); t < end.getTime(); t += DAY_MS) {
    const day = dayKey(new Date(t));
    const c = (t >= open.getTime() ? live.get(day) : byDay.get(day)) as Partial<DayCounts> | undefined;
    const f = byDay.get(day)?.flag_evaluations ?? 0;
    daily.push({ day, events: c?.events ?? 0, replay_sessions: c?.replay_sessions ?? 0, replay_bytes: c?.replay_bytes ?? 0, flag_evaluations: f, projects: c?.projects ?? 0 });
  }
  return daily;
}
