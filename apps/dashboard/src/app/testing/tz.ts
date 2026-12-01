const env = () => (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;

/** Switches the process time zone (specs only); returns the function that puts it back. For async tests: call it in `try`, restore in `finally`. */
export function setTimezone(tz: string): () => void {
  const previous = env()['TZ'];
  env()['TZ'] = tz;
  return () => { if (previous === undefined) delete env()['TZ']; else env()['TZ'] = previous; };
}

/**
 * Runs `fn` with the process time zone switched to `tz` (specs only). The dashboard reads local days, so the DST edge cases
 * (23 h and 25 h days) must be tested in a zone that has them whatever zone the machine or CI runs in.
 */
export function inTimezone<T>(tz: string, fn: () => T): T {
  const restore = setTimezone(tz);
  try { return fn(); } finally { restore(); }
}
