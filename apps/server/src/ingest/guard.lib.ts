// Pure helpers of the ingestion front door (unit-tested in guard.lib.test.ts).
import { isIPv4, isIPv6 } from 'node:net';

/**
 * Rate-limit bucket of a client address. IPv4 stays as is. IPv6 is grouped by /64: one subscriber normally owns a whole /64
 * (the smallest block a host may be given), so keying on the full address would hand an attacker 2^64 fresh buckets.
 * IPv4-mapped addresses (::ffff:1.2.3.4, what Node reports on a dual-stack socket) fall back to their IPv4 bucket.
 * The address is `req.ip`: behind a reverse proxy it is the client's only when TRUST_PROXY names that proxy (X-Forwarded-For
 * is ignored otherwise). Without it every client shares the proxy's bucket, so the per-IP limits and the anonymous budget
 * (ANON_RPS) throttle the whole site together instead of one caller.
 */
export function ipBucket(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const addr = ip.split('%')[0].toLowerCase(); // zone id (fe80::1%eth0)
  if (isIPv4(addr)) return addr;
  if (!isIPv6(addr)) return addr.slice(0, 64);
  const groups = expandIPv6(addr);
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
}

function expandIPv6(addr: string): number[] {
  let a = addr;
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(a); // embedded IPv4 tail (::ffff:1.2.3.4) becomes two hextets
  if (v4) {
    const [b0, b1, b2, b3] = v4[1].split('.').map(Number);
    a = `${a.slice(0, -v4[1].length)}${((b0 << 8) | b1).toString(16)}:${((b2 << 8) | b3).toString(16)}`;
  }
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? [] : tail ? tail.split(':') : [];
  const fill = tail === undefined ? [] : new Array(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map((x) => Number.parseInt(x, 16));
}

/** Where a client puts its key in a JSON body: SDKs serialize `api_key` first, so the head of the body is enough. */
const SNIFF_BYTES = 1024;
const API_KEY_IN_HEAD = /"api_key"\s*:\s*"(pk_[^"\\\s]{1,97})"/;

/**
 * Best-effort read of the body's `api_key` without parsing the JSON (a 2 MiB parse is synchronous). It is only a hint that
 * lets the caller skip the anonymous budget for a known key: the authoritative key is always the parsed one, which is
 * authenticated and charged by gate() whatever the hint said, so a wrong guess (a nested `api_key` property, a repeated
 * key) cannot let a request in. It cannot turn a valid key away either: when the hinted key is refused (origin, suspension,
 * budget) the caller parses on the anonymous budget and judges the real key (IngestService.admitBody). Its cost is that
 * the hinted key's per-key budget is charged for a body that may carry another key.
 */
export function sniffApiKey(body: Buffer): string | undefined {
  return API_KEY_IN_HEAD.exec(body.subarray(0, SNIFF_BYTES).toString('latin1'))?.[1];
}
