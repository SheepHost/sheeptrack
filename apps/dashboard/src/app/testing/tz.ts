/**
 * Runs `fn` with the process time zone switched to `tz` (specs only). The dashboard reads local days, so the DST edge cases
 * (23 h and 25 h days) must be tested in a zone that has them whatever zone the machine or CI runs in.
 */
export function inTimezone<T>(tz: string, fn: () => T): T {
  const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
  const previous = env['TZ'];
  env['TZ'] = tz;
  try { return fn(); } finally { if (previous === undefined) delete env['TZ']; else env['TZ'] = previous; }
}
