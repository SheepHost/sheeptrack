import { registerDecorator, type ValidationOptions } from 'class-validator';

/** Shape of an IANA name (`UTC`, `Europe/Paris`, `America/Argentina/Buenos_Aires`, `Etc/GMT+5`): rejects UTC offsets such as `+01:00`, which Intl and PostgreSQL read with opposite signs. */
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/** True when `v` names a time zone the runtime knows. The project timezone ends up in `AT TIME ZONE` of every analysis: an unknown one fails them all. */
export function isTimeZone(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 64 || !IANA_SHAPE.test(v)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

export const IsTimeZone = (options?: ValidationOptions) => (target: object, propertyName: string) =>
  registerDecorator({
    name: 'isTimeZone', target: target.constructor, propertyName, options: { message: `${propertyName} must be an IANA time zone such as Europe/Paris or UTC`, ...options },
    validator: { validate: isTimeZone },
  });

const DAY_MS = 86_400_000;
const clocks = new Map<string, Intl.DateTimeFormat>();
/** The wall clock of an instant in a zone, as the UTC instant that has the same digits. */
function wallClock(at: Date, tz: string): number {
  let f = clocks.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    clocks.set(tz, f);
  }
  const p: Record<string, number> = {};
  for (const x of f.formatToParts(at)) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) + at.getUTCMilliseconds();
}
/** Offset of the zone from UTC at that instant, in ms (positive east of Greenwich). */
export const zoneOffset = (at: Date, tz: string): number => wallClock(at, tz) - at.getTime();

/** The instant at which the clock of `tz` reads `wall`: the first of the two when it happens twice, just after the gap when it is skipped. */
function fromWall(wall: number, tz: string): Date {
  const before = zoneOffset(new Date(wall - DAY_MS), tz), after = zoneOffset(new Date(wall + DAY_MS), tz);
  const hit = [wall - before, wall - after].sort((a, b) => a - b).find((t) => wallClock(new Date(t), tz) === wall);
  return new Date(hit ?? wall - before);
}

/** `at` moved by `n` calendar days: same time on the clock of `tz`, whatever the clock changes in between. */
export const shiftDays = (at: Date, n: number, tz: string): Date => fromWall(wallClock(at, tz) + n * DAY_MS, tz);

/** Calendar day (YYYY-MM-DD) of an instant in `tz`. */
export const localDay = (at: Date, tz: string): string => new Date(wallClock(at, tz)).toISOString().slice(0, 10);

/** Midnight, in `tz`, of the calendar day that holds `at`. */
export const startOfDay = (at: Date, tz: string): Date => fromWall(Date.parse(`${localDay(at, tz)}T00:00:00Z`), tz);
