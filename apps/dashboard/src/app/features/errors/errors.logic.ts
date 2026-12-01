import { Bounds, Issue, IssueStatus } from '../../core/api-observe';
import { Filters } from '../../core/filters';

/** Status filter of the list: the default view hides what is done with. */
export const STATUS_FILTERS = { active: 'open,regressed', resolved: 'resolved', ignored: 'ignored', all: 'open,regressed,resolved,ignored' } as const;
export type StatusFilter = keyof typeof STATUS_FILTERS;
export const ISSUE_SORTS = ['lastSeen', 'firstSeen', 'count'] as const;

export const isStatusFilter = (v: unknown): v is StatusFilter => typeof v === 'string' && Object.hasOwn(STATUS_FILTERS, v); // not `in`: `?status=constructor` walks the prototype
export const isIssueSort = (v: unknown): v is (typeof ISSUE_SORTS)[number] => ISSUE_SORTS.includes(v as never);

export function parseIssueParams(p: Record<string, unknown>): { status: StatusFilter; sort: (typeof ISSUE_SORTS)[number]; q: string | null } {
  return { status: isStatusFilter(p['status']) ? p['status'] : 'active', sort: isIssueSort(p['sort']) ? p['sort'] : 'lastSeen', q: typeof p['q'] === 'string' && p['q'] ? p['q'] : null };
}

export function toIssuesQuery(o: { status: StatusFilter; sort: string; q: string | null }, g: Pick<Filters, 'version'>, b: Bounds, cursor?: string | null) {
  return { status: STATUS_FILTERS[o.status], sort: o.sort, q: o.q ?? undefined, version: g.version ?? undefined, from: b.from.toISOString(), to: b.to.toISOString(), limit: 25, cursor: cursor ?? undefined };
}

/** Status after an action, applied optimistically before the server answers. */
export const withStatus = (i: Issue, status: 'open' | 'resolved' | 'ignored'): Issue => ({ ...i, status, resolvedVersion: status === 'resolved' ? i.lastVersion : null });
export const canTransition = (from: IssueStatus, to: 'open' | 'resolved' | 'ignored') => (to === 'open' ? from !== 'open' && from !== 'regressed' : from !== to);
