import type { AuditFilters, Member } from './organization.api';

/** What the form holds: dates are the day pickers' `YYYY-MM-DD` strings, in the viewer's time zone. */
export interface AuditForm { actor: string; action: string; q: string; from: string; to: string }
export const EMPTY_AUDIT_FORM: AuditForm = { actor: '', action: '', q: '', from: '', to: '' };

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Local midnight of a picked day, as the instant the server compares with; `plusDays` 1 gives the end of the day (exclusive). */
export function dayInstant(day: string, plusDays = 0): string | undefined {
  const m = DAY.exec(day);
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + plusDays);
  return Number.isNaN(+d) ? undefined : d.toISOString();
}

/** The log stores `user:<id>` and the list shows the member's e-mail: an e-mail typed as the actor is turned back into the stored form. */
export function actorFilter(text: string, members: readonly Pick<Member, 'userId' | 'email'>[]): string {
  const v = text.trim(), m = members.find((x) => x.email.toLowerCase() === v.toLowerCase());
  return m ? `user:${m.userId}` : v;
}

/** Filters for the API, or an error key when the dates are reversed. The last day picked is included. */
export function toFilters(f: AuditForm, members: readonly Pick<Member, 'userId' | 'email'>[] = []): { filters: AuditFilters } | { error: 'dateOrder' } {
  const from = dayInstant(f.from), to = dayInstant(f.to, 1);
  if (from && to && from >= to) return { error: 'dateOrder' };
  return { filters: { actor: actorFilter(f.actor, members), action: f.action.trim(), q: f.q.trim(), from, to } };
}
