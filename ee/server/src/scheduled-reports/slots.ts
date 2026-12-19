// Time arithmetic of scheduled reports: when the next mail is due and which period it covers, in the time zone chosen with the schedule.
// Pure functions (no clock, no database) so the edges are tested one by one: daylight-saving gaps and folds, month ends, the 1st of the month.

export type Frequency = 'weekly' | 'monthly';
export interface SlotRule { frequency: Frequency; /** 1 (Monday) to 7 (Sunday); weekly only. */ weekday?: number | null; /** 0 to 23, local time. */ hour: number; timeZone: string }
export interface Period { from: Date; to: Date; previousFrom: Date; previousTo: Date }
interface Ymd { y: number; m: number; d: number }

const DAY = 86_400_000;
const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    formatters.set(tz, f);
  }
  return f;
}

/** The wall clock of an instant in a zone, as the UTC instant that has the same digits (a zone-less "local time"). */
function wallClock(at: Date, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of fmt(tz).formatToParts(at)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
/** Offset of the zone from UTC at that instant, in ms (positive east of Greenwich). */
const offsetAt = (at: Date, tz: string) => wallClock(at, tz) - Math.floor(at.getTime() / 1000) * 1000;

export const ymdOf = (at: Date, tz: string): Ymd => { const w = new Date(wallClock(at, tz)); return { y: w.getUTCFullYear(), m: w.getUTCMonth() + 1, d: w.getUTCDate() }; };
const addDays = ({ y, m, d }: Ymd, n: number): Ymd => { const w = new Date(Date.UTC(y, m - 1, d + n)); return { y: w.getUTCFullYear(), m: w.getUTCMonth() + 1, d: w.getUTCDate() }; };
const addMonths = ({ y, m }: Ymd, n: number): Ymd => { const w = new Date(Date.UTC(y, m - 1 + n, 1)); return { y: w.getUTCFullYear(), m: w.getUTCMonth() + 1, d: 1 }; };
/** ISO weekday of a calendar day: 1 = Monday ... 7 = Sunday. */
const isoWeekday = ({ y, m, d }: Ymd) => ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7) + 1;

/**
 * The instant at which the wall clock of `tz` reads `day` `hour`:00. Daylight saving: a time that does not exist (spring gap) is the first
 * instant after the gap; a time that happens twice (autumn fold) is the first of the two.
 */
export function zonedInstant(day: Ymd, hour: number, tz: string): Date {
  const wall = Date.UTC(day.y, day.m - 1, day.d, hour, 0, 0);
  // The offsets in force a day before and a day after: at most one transition lies in between, so one of them is the right one on each side.
  const candidates = [...new Set([offsetAt(new Date(wall - DAY), tz), offsetAt(new Date(wall + DAY), tz)])]
    .map((off) => new Date(wall - off))
    .filter((c) => wallClock(c, tz) === wall)
    .sort((a, b) => a.getTime() - b.getTime());
  if (candidates.length) return candidates[0];
  // Gap: the wall time was skipped. Read it with the offset from before the gap: that lands right after the gap (02:30 becomes 03:30).
  return new Date(wall - offsetAt(new Date(wall - DAY), tz));
}

/** First slot strictly after `after`. */
export function nextSlot(rule: SlotRule, after: Date): Date {
  const today = ymdOf(after, rule.timeZone);
  if (rule.frequency === 'weekly') {
    const wd = rule.weekday ?? 1;
    for (let i = 0; i <= 8; i++) {
      const day = addDays(today, i);
      if (isoWeekday(day) !== wd) continue;
      const at = zonedInstant(day, rule.hour, rule.timeZone);
      if (at.getTime() > after.getTime()) return at;
    }
    throw new Error('no weekly slot found'); // unreachable: a 9-day window holds the weekday twice
  }
  for (let i = 0; i <= 2; i++) {
    const at = zonedInstant(addMonths(today, i), rule.hour, rule.timeZone);
    if (at.getTime() > after.getTime()) return at;
  }
  throw new Error('no monthly slot found');
}

/**
 * What a report covers. Weekly: the 7 whole days that ended at midnight (local) of the slot's day. Monthly: the whole calendar month before the
 * slot's month. The period before it (same length for weeks, the month before for months) gives the change. `at` is the slot, or "now" for a test.
 */
export function periodFor(frequency: Frequency, at: Date, tz: string): Period {
  const day = ymdOf(at, tz);
  const mid = (d: Ymd) => zonedInstant(d, 0, tz);
  if (frequency === 'weekly') {
    return { to: mid(day), from: mid(addDays(day, -7)), previousTo: mid(addDays(day, -7)), previousFrom: mid(addDays(day, -14)) };
  }
  const first = addMonths(day, 0);
  return { to: mid(first), from: mid(addMonths(first, -1)), previousTo: mid(addMonths(first, -1)), previousFrom: mid(addMonths(first, -2)) };
}

/** Local calendar days of a period, for the title of a report: `to` is exclusive, so the last day is the one before it. */
export function periodDays(p: Pick<Period, 'from' | 'to'>, tz: string): { from: Ymd; to: Ymd } {
  return { from: ymdOf(p.from, tz), to: ymdOf(new Date(p.to.getTime() - 1), tz) };
}

export const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
