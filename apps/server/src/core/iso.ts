import { BadRequestException } from '@nestjs/common';

const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * True for a UTC instant exactly as `Date.prototype.toISOString` writes it (the shape of every cursor the API issues).
 * `Date.parse` alone is too lenient for a value that goes into `::timestamptz`: it reads '1' or '2026' as a date, PostgreSQL does not.
 * The round trip rejects the days that do not exist (2026-02-31).
 */
export const isIsoInstant = (s: unknown): s is string => typeof s === 'string' && ISO_MS.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s; // toISOString throws on an invalid date (month 13)

/**
 * A user-supplied date as the canonical UTC instant PostgreSQL reads the same way JavaScript does; 400 for what neither reads
 * (2026-02-31, 2026-13-01, a week date). The DTOs check the day with `IsISO8601({ strict: true })`; this covers the callers that skip them.
 */
export function instantOf(value: string, field: string): string {
  const d = new Date(value);
  const real = !Number.isNaN(+d) && /^\d{4}-\d{2}-\d{2}/.test(value) && new Date(Date.UTC(+value.slice(0, 4), +value.slice(5, 7) - 1, +value.slice(8, 10))).getUTCDate() === +value.slice(8, 10);
  if (!real) throw new BadRequestException(`${field} must be a real ISO 8601 date`);
  return d.toISOString();
}
