import type { RemoteConfig } from '@sheeptrack/protocol';
/**
 * Debug-mode messages with the fix. Loaded on demand (and only when `debug: true`), so it adds nothing to the core bundle.
 * Each message is logged once per page.
 */
export type HintCode = 'key' | 'host' | 'unauthorized' | 'origin' | 'consent' | 'strict';

const told = new Set<string>();

/** The server's own reason (Nest answers `{ message }`), when the body is readable. */
async function reason(r: Response | null | undefined): Promise<string> {
  try { const j = await r?.clone().json(); return typeof j?.message === 'string' ? ` Server says: "${j.message.slice(0, 200)}".` : ''; } catch { return ''; }
}

/**
 * What the core hands over, as one value (it keeps the call sites small):
 * - a Response the server answered with: a 401 or a 403 is explained;
 * - a valid config: explained when it carries no consent banner, and when its exempt measurement drops custom events;
 * - anything else is what init was given as the public key, when it refused its arguments (a usable key means the host is the problem).
 */
export async function explain(a: unknown, host?: string, key?: string): Promise<void> {
  if (a instanceof Response) {
    if (a.status === 401 || a.status === 403) await say(a.status === 401 ? 'unauthorized' : 'origin', { host, key, res: a });
  } else if (a && typeof a === 'object') {
    const c = a as Pick<RemoteConfig, 'consent' | 'measurement'>;
    if (c.consent == null) await say('consent', {});
    if ((c.consent ?? c.measurement)?.exempt_analytics) await say('strict', {});
  } else await say(a && typeof a === 'string' ? 'host' : 'key', {});
}

async function say(code: HintCode, c: { host?: string; key?: string; res?: Response }): Promise<void> {
  if (told.has(code)) return;
  told.add(code);
  const origin = typeof location === 'undefined' ? '' : location.origin;
  const doctor = c.host && c.key ? ` Run a full check: ${c.host}/i/v1/doctor?key=${encodeURIComponent(c.key)}&origin=${encodeURIComponent(origin)}` : '';
  let m: string;
  if (code === 'key') m = 'No public key: init(publicKey, { host }) needs the project public key (pk_...). Copy it from Settings > Installation.';
  else if (code === 'host') m = 'No host: init(publicKey, { host }) needs the address of your SheepTrack server, for example https://analytics.example.com.';
  else if (code === 'unauthorized') m = `The server refused the public key (401): it is unknown or revoked. Copy the current key (pk_...) from Settings > Installation.${await reason(c.res)}${doctor}`;
  else if (code === 'origin') m = `The server refused the origin ${origin} (403). Add it in Settings > Project > Allowed origins (wildcards such as https://*.example.com work).${await reason(c.res)}${doctor}`;
  else if (code === 'strict') m = 'Exempt measurement is on: until the visitor accepts audience measurement, only page views, clicks and scroll depth are sent. Custom events (track, data-pt-event), errors, console, network and flags are dropped, not sent later, and flags give their default.';
  else m = 'No consent banner is published for this project: the SDK measures without cookies or storage and never records replays. Publish a banner in Consent to go further.';
  (code === 'consent' || code === 'strict' ? console.info : console.warn)('[sheeptrack] ' + m);
}

/** Tests only: forget what was already logged. */
export const resetHints = () => told.clear();
