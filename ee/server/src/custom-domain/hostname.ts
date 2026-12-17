import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';

export type HostnameRefusal = 'empty' | 'invalid' | 'wildcard' | 'ip' | 'too_long' | 'apex' | 'internal' | 'own';

/** Top-level names that never reach the public DNS (RFC 6761, RFC 6762, ICANN's .internal, common LAN suffixes). */
const INTERNAL_TLDS = new Set(['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'test', 'invalid', 'example', 'arpa', 'onion', 'alt', 'localdomain', 'home-arpa']);
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;

/**
 * Turns what a customer typed into the host name stored and matched (lower-case ASCII, punycode for international names), or the reason it is refused.
 * A pasted URL (https://stats.example.com/) is accepted for its host. Refused: IP addresses, wildcards, internal names, a bare domain
 * (a CNAME needs a subdomain such as stats.example.com) and the instance's own names (`own`: PUBLIC_URL host, CNAME target, player host).
 */
export function parseHostname(input: unknown, own: readonly string[] = []): { ok: true; hostname: string } | { ok: false; reason: HostnameRefusal } {
  if (typeof input !== 'string' || !input.trim()) return { ok: false, reason: 'empty' };
  let raw = input.trim();
  if (raw.length > 300) return { ok: false, reason: 'too_long' };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      if (u.username || u.password || u.port) return { ok: false, reason: 'invalid' };
      raw = u.hostname;
    } catch { return { ok: false, reason: 'invalid' }; }
  }
  raw = raw.replace(/\/+$/, '');
  if (raw.includes('*')) return { ok: false, reason: 'wildcard' };
  const bare = raw.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return { ok: false, reason: 'ip' };
  if (/[\s/:@\\?#%_]/.test(raw)) return { ok: false, reason: 'invalid' };
  const ascii = domainToASCII(raw.toLowerCase().replace(/\.$/, ''));
  if (!ascii) return { ok: false, reason: 'invalid' };
  if (isIP(ascii)) return { ok: false, reason: 'ip' }; // full-width digits and the like normalize to an address
  if (ascii.length > 253) return { ok: false, reason: 'too_long' };
  const labels = ascii.split('.');
  if (labels.some((l) => !LABEL.test(l))) return { ok: false, reason: labels.some((l) => l.length > 63) ? 'too_long' : 'invalid' };
  const tld = labels[labels.length - 1];
  if (INTERNAL_TLDS.has(tld) || ascii.endsWith('.home.arpa')) return { ok: false, reason: 'internal' };
  if (!TLD.test(tld)) return { ok: false, reason: labels.length === 1 ? 'internal' : 'invalid' };
  if (labels.length < 3) return { ok: false, reason: 'apex' };
  for (const o of own.map((h) => h.toLowerCase().replace(/\.$/, '')).filter(Boolean)) {
    if (ascii === o || ascii.endsWith(`.${o}`)) return { ok: false, reason: 'own' };
  }
  return { ok: true, hostname: ascii };
}
