import { Resolver } from 'node:dns/promises';

/** The TXT record proving the customer controls the name: on its own label, since nothing else may sit next to a CNAME. */
export const TXT_PREFIX = '_sheeptrack-domain.';
export const txtValue = (token: string) => `sheeptrack-domain=${token}`;

/** The two records shown to the customer. */
export function dnsRecords(hostname: string, token: string, target: string) {
  return [
    { type: 'CNAME' as const, name: hostname, value: target },
    { type: 'TXT' as const, name: `${TXT_PREFIX}${hostname}`, value: txtValue(token) },
  ];
}

/** The subset of node's Resolver used here, so tests can answer without a network. */
export interface DnsResolver {
  resolveCname(name: string): Promise<string[]>;
  resolveTxt(name: string): Promise<string[][]>;
  resolve4(name: string): Promise<string[]>;
  resolve6(name: string): Promise<string[]>;
}

/** 3 s per try, 2 tries: a "Check now" click answers within about 15 s in the worst case (TXT, CNAME, then the address fallback). */
export function defaultResolver(): DnsResolver {
  return new Resolver({ timeout: 3000, tries: 2 });
}

export type DnsProblem =
  | 'cname_missing' // no CNAME and no address: the name does not exist yet
  | 'cname_elsewhere' // a CNAME to another name (detail: that name)
  | 'a_elsewhere' // addresses, but not the instance's (detail: the addresses), often a proxy such as Cloudflare's orange cloud
  | 'txt_missing'
  | 'txt_mismatch' // a TXT record, not the expected value (detail: what was found)
  | 'dns_timeout'; // the resolver gave no answer (timeout, SERVFAIL): says nothing about the records

export type DnsResult = { ok: true } | { ok: false; reason: DnsProblem; detail?: string; transient: boolean };

const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND', 'NOTFOUND', 'ENONAME']);
const clean = (n: string) => n.toLowerCase().replace(/\.$/, '');
const short = (s: string) => (s.length > 120 ? `${s.slice(0, 117)}...` : s);

/** [] for "no such record", the answer otherwise; a failure of the resolver itself is rethrown as transient. */
async function ask<T>(q: () => Promise<T[]>): Promise<T[]> {
  try {
    return await q();
  } catch (e) {
    if (NO_RECORD.has((e as { code?: string }).code ?? '')) return [];
    throw Object.assign(new Error('dns'), { transient: true, code: (e as { code?: string }).code });
  }
}

async function addresses(r: DnsResolver, name: string): Promise<string[]> {
  const [v4, v6] = await Promise.all([ask(() => r.resolve4(name)), ask(() => r.resolve6(name))]);
  return [...v4, ...v6];
}

/**
 * The CNAME first (what the customer sees in the dashboard first), then the TXT. A CNAME to the target passes; so does a name whose addresses
 * are among the target's (CNAME flattening, a CNAME chain through another name). A resolver failure is `transient`: the periodic check must
 * not take an active domain down for it.
 */
export async function checkDns(r: DnsResolver, hostname: string, token: string, target: string): Promise<DnsResult> {
  try {
    const cname = (await ask(() => r.resolveCname(hostname))).map(clean);
    if (!cname.includes(clean(target))) {
      const [mine, theirs] = await Promise.all([addresses(r, target), addresses(r, hostname)]);
      const reached = theirs.some((a) => mine.includes(a));
      if (!reached) {
        if (cname.length) return { ok: false, reason: 'cname_elsewhere', detail: short(cname[0]), transient: false };
        if (theirs.length) return { ok: false, reason: 'a_elsewhere', detail: short(theirs.slice(0, 3).join(', ')), transient: false };
        return { ok: false, reason: 'cname_missing', transient: false };
      }
    }
    const txt = (await ask(() => r.resolveTxt(`${TXT_PREFIX}${hostname}`))).map((chunks) => chunks.join(''));
    if (!txt.length) return { ok: false, reason: 'txt_missing', transient: false };
    if (!txt.includes(txtValue(token))) return { ok: false, reason: 'txt_mismatch', detail: short(txt[0]), transient: false };
    return { ok: true };
  } catch (e) {
    if ((e as { transient?: boolean }).transient) return { ok: false, reason: 'dns_timeout', detail: (e as { code?: string }).code, transient: true };
    throw e;
  }
}
