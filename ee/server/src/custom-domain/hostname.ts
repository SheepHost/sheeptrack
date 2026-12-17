import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { trimEndChar } from '@sheeptrack/server/core/trim.js';

export type HostnameRefusal = 'empty' | 'invalid' | 'wildcard' | 'ip' | 'too_long' | 'apex' | 'internal' | 'own';
type Parsed = { ok: true; hostname: string } | { ok: false; reason: HostnameRefusal };

/** Top-level names that never reach the public DNS (RFC 6761, RFC 6762, ICANN's .internal, common LAN suffixes). */
const INTERNAL_TLDS = new Set(['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'test', 'invalid', 'example', 'arpa', 'onion', 'alt', 'localdomain', 'home-arpa']);
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

const refuse = (reason: HostnameRefusal): Parsed => ({ ok: false, reason });

/** The host of a pasted URL, else the input as is; undefined for a URL with credentials or a port, or one that does not parse. */
function hostOf(raw: string): string | undefined {
  if (!SCHEME.test(raw)) return raw;
  try {
    const u = new URL(raw);
    return u.username || u.password || u.port ? undefined : u.hostname;
  } catch {
    return undefined;
  }
}

/** Refusals that need no DNS normalization: wildcards, IP addresses (bracketed or not), characters no host name has. */
function syntaxRefusal(raw: string): HostnameRefusal | undefined {
  if (raw.includes('*')) return 'wildcard';
  if (isIP(raw.replace(/^\[|\]$/g, ''))) return 'ip';
  if (/[\s/:@\\?#%_]/.test(raw)) return 'invalid';
  return undefined;
}

function isOwn(ascii: string, own: readonly string[]): boolean {
  return own.map((h) => h.toLowerCase().replace(/\.$/, '')).filter(Boolean).some((o) => ascii === o || ascii.endsWith(`.${o}`));
}

/** Refusals of the normalized ASCII name: length, labels, internal or unknown top-level name, bare domain, our own names. */
function nameRefusal(ascii: string, own: readonly string[]): HostnameRefusal | undefined {
  if (isIP(ascii)) return 'ip'; // full-width digits and the like normalize to an address
  if (ascii.length > 253) return 'too_long';
  const labels = ascii.split('.');
  if (labels.some((l) => !LABEL.test(l))) return labels.some((l) => l.length > 63) ? 'too_long' : 'invalid';
  const tld = labels.at(-1) ?? '';
  if (INTERNAL_TLDS.has(tld) || ascii.endsWith('.home.arpa')) return 'internal';
  if (!TLD.test(tld)) return labels.length === 1 ? 'internal' : 'invalid';
  if (labels.length < 3) return 'apex';
  return isOwn(ascii, own) ? 'own' : undefined;
}

/**
 * Turns what a customer typed into the host name stored and matched (lower-case ASCII, punycode for international names), or the reason it is refused.
 * A pasted URL (https://stats.example.com/) is accepted for its host. Refused: IP addresses, wildcards, internal names, a bare domain
 * (a CNAME needs a subdomain such as stats.example.com) and the instance's own names (`own`: PUBLIC_URL host, CNAME target, player host).
 */
export function parseHostname(input: unknown, own: readonly string[] = []): Parsed {
  if (typeof input !== 'string' || !input.trim()) return refuse('empty');
  const trimmed = input.trim();
  if (trimmed.length > 300) return refuse('too_long');
  const host = hostOf(trimmed);
  if (host === undefined) return refuse('invalid');
  const raw = trimEndChar(host, '/');
  const early = syntaxRefusal(raw);
  if (early) return refuse(early);
  const ascii = domainToASCII(raw.toLowerCase().replace(/\.$/, ''));
  if (!ascii) return refuse('invalid');
  const reason = nameRefusal(ascii, own);
  return reason ? refuse(reason) : { ok: true, hostname: ascii };
}
