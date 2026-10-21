import { BlockList, isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

const blocked = new BlockList();
for (const [n, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(n, p, 'ipv4');
for (const [n, p] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(n, p, 'ipv6');

type Resolver = (host: string) => Promise<{ address: string }[]>;

/**
 * Throws unless every address of the URL's host is public (SSRF guard for tenant-supplied URLs).
 * shortcut: validation and the actual connection resolve DNS separately (rebinding window), pin the IP if that matters.
 */
export async function assertPublicUrl(url: string | URL, resolve: Resolver = (h) => lookup(h, { all: true })): Promise<void> {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  const addrs = isIP(host) ? [{ address: host }] : await resolve(host);
  if (!addrs.length) throw new Error(`Cannot resolve ${host}`);
  for (const { address } of addrs) {
    if (blocked.check(address, address.includes(':') ? 'ipv6' : 'ipv4')) throw new Error(`Address of ${host} is not public`);
  }
}

/** fetch that validates every URL and refuses redirects (a 3xx could point to an internal address). */
export async function safeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  await assertPublicUrl(input instanceof Request ? input.url : input);
  const res = await fetch(input, { ...init, redirect: 'manual' });
  if (res.status >= 300 && res.status < 400) throw new Error('Redirects are not allowed');
  return res;
}
