const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * True for a UTC instant exactly as `Date.prototype.toISOString` writes it (the shape of every cursor the API issues).
 * `Date.parse` alone is too lenient for a value that goes into `::timestamptz`: it reads '1' or '2026' as a date, PostgreSQL does not.
 * The round trip rejects the days that do not exist (2026-02-31).
 */
export const isIsoInstant = (s: unknown): s is string => typeof s === 'string' && ISO_MS.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString() === s; // toISOString throws on an invalid date (month 13)
