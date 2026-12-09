import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { Agent, fetch as undiciFetch } from 'undici';

const blocked = new BlockList();
for (const [n, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4], ['192.0.0.0', 24], ['192.0.2.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['255.255.255.255', 32]] as const) blocked.addSubnet(n, p, 'ipv4');
for (const [n, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['2001::', 32], ['2001:db8::', 32], ['100::', 64], ['ff00::', 8]] as const) blocked.addSubnet(n, p, 'ipv6');

// IPv6 without a decodable embedded IPv4 must be global unicast: every other transition/translation range is refused.
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');

type Resolver = (host: string) => Promise<{ address: string }[]>;

/** IPv4 embedded in ::a.b.c.d, ::ffff:a.b.c.d, NAT64 (64:ff9b::/96) and 6to4 (2002::/16), else undefined. */
function embeddedV4(ip: string): string | undefined {
  const [head, tail] = new URL(`http://[${ip}]`).hostname.slice(1, -1).split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const g = [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t].map((x) => Number.parseInt(x, 16));
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  const v4 = (a: number, b: number) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
  if (zeros(6) || (zeros(5) && g[5] === 0xffff)) return v4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6], g[7]);
  if (g[0] === 0x2002) return v4(g[1], g[2]);
}

function check(host: string, addrs: { address: string }[]) {
  if (!addrs.length) throw new Error(`Cannot resolve ${host}`);
  for (const { address } of addrs) {
    const v6 = address.includes(':');
    const v4 = v6 ? embeddedV4(address) : undefined;
    if (blocked.check(address, v6 ? 'ipv6' : 'ipv4') || (v4 ? blocked.check(v4, 'ipv4') : v6 && !global6.check(address, 'ipv6'))) throw new Error(`Address of ${host} is not public`);
  }
}

/** Throws unless every address of the URL's host is public (SSRF guard for tenant-supplied URLs). */
export async function assertPublicUrl(url: string | URL, resolve: Resolver = (h) => lookup(h, { all: true })): Promise<void> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  check(host, isIP(host) ? [{ address: host }] : await resolve(host));
}

/** Connection-time lookup: the socket only ever uses addresses validated here, which closes the DNS rebinding window. */
export const pinnedLookup = (resolve: Resolver = (h) => lookup(h, { all: true })) =>
  (host: string, opts: { all?: boolean }, cb: (err: Error | null, address?: unknown, family?: number) => void) => {
    resolve(host).then((addrs) => {
      try { check(host, addrs); } catch (e) { return cb(e as Error); }
      const list = addrs as { address: string; family?: number }[];
      if (opts.all) cb(null, list.map((a) => ({ address: a.address, family: a.family ?? (a.address.includes(':') ? 6 : 4) })));
      else cb(null, list[0].address, list[0].family ?? (list[0].address.includes(':') ? 6 : 4));
    }, cb);
  };

const agent = new Agent({ connect: { lookup: pinnedLookup() as never } });

/** Largest body accepted from a tenant-configured identity provider (discovery document, JWKS, token, userinfo). */
export const IDP_MAX_BODY_BYTES = 1024 * 1024;
/** Deadline for one request to a tenant-configured identity provider, from the start of the request to the last body byte. */
export const IDP_TIMEOUT_MS = 10_000;

export interface FetchLimits { maxBytes: number; timeoutMs: number }
type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Wraps a fetch so that one call has a single deadline covering connection, headers and the whole body, and the body
 * is cut off once it exceeds maxBytes (checked on content-length and while streaming). Failures reject with an Error.
 */
export function boundedFetch(doFetch: FetchFn, { maxBytes, timeoutMs }: FetchLimits): FetchFn {
  return async (input, init) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error(`Request timed out after ${timeoutMs} ms`)), timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, ac.signal]) : ac.signal;
    const done = () => clearTimeout(timer);
    try {
      const aborted = new Promise<never>((_, rej) => signal.addEventListener('abort', () => rej(signal.reason ?? new Error('Aborted')), { once: true }));
      aborted.catch(() => undefined); // never an unhandled rejection when nobody is racing it
      const pending = doFetch(input, { ...init, signal });
      pending.catch(() => undefined); // the race below may settle first
      const res = await Promise.race([pending, aborted]);
      const declared = Number(res.headers.get('content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        void res.body?.cancel().catch(() => undefined);
        throw new Error(`Response body exceeds ${maxBytes} bytes`);
      }
      if (!res.body) { done(); return res; }
      const reader = res.body.getReader();
      let seen = 0;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const chunk = await Promise.race([reader.read(), aborted]);
            if (chunk.done) { done(); controller.close(); return; }
            seen += chunk.value.byteLength;
            if (seen > maxBytes) throw new Error(`Response body exceeds ${maxBytes} bytes`);
            controller.enqueue(chunk.value);
          } catch (e) {
            done();
            ac.abort(e);
            reader.cancel().catch(() => undefined);
            controller.error(e);
          }
        },
        cancel(reason) { done(); ac.abort(reason); return reader.cancel(reason).catch(() => undefined); },
      });
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      done();
      ac.abort(e);
      throw e;
    }
  };
}

const rawSafeFetch: FetchFn = async (input, init) => {
  await assertPublicUrl(input instanceof Request ? input.url : input);
  const res = (await undiciFetch(input as never, { ...init, redirect: 'manual', dispatcher: agent } as never)) as unknown as Response;
  if (res.status >= 300 && res.status < 400) {
    void res.body?.cancel().catch(() => undefined);
    throw new Error('Redirects are not allowed');
  }
  return res;
};

/**
 * fetch for tenant-supplied URLs: validates every URL, pins validated IPs for the connection, refuses redirects,
 * and bounds both the time (IDP_TIMEOUT_MS) and the body size (IDP_MAX_BODY_BYTES) of each call.
 */
export const safeFetch: FetchFn = boundedFetch(rawSafeFetch, { maxBytes: IDP_MAX_BODY_BYTES, timeoutMs: IDP_TIMEOUT_MS });
