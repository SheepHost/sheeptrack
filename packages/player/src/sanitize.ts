// Defense in depth for SEC-07: the replay iframe is already sandboxed without allow-scripts and CSP blocks inline
// script, but we also strip anything executable from recorded data before it reaches the DOM.

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'data', 'poster', 'background']);
// eslint-disable-next-line no-control-regex
const BAD_URL = /^(?:javascript|vbscript|data:text\/html)/i;

export function cleanAttributes(attrs: Record<string, unknown> | undefined): void {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    const name = k.toLowerCase();
    // eslint-disable-next-line no-control-regex
    if (name.startsWith('on') || name === 'srcdoc' || (URL_ATTRS.has(name) && typeof v === 'string' && BAD_URL.test(v.replace(/[\u0000- ]/g, '')))) delete attrs[k];
  }
}

const RESOLVED = new Set(['href', 'src', 'poster']);
const decode = (v: string) => { try { return decodeURI(v); } catch { return v; } }; // older SDKs percent-encoded the whole srcset
const resolve = (u: string, base: string) => { try { return u.startsWith('data:') ? u : new URL(u, base).href; } catch { return u; } };

/** Relative URLs (older SDKs recorded same-origin ones as paths) resolve against the recorded page, not the player's origin. */
export function absolutize(attrs: Record<string, unknown> | undefined, base: string | undefined): void {
  if (!attrs || !base) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v !== 'string') continue;
    const name = k.toLowerCase();
    if (RESOLVED.has(name)) attrs[k] = resolve(v, base);
    else if (name === 'srcset') attrs[k] = decode(v).split(/,\s+/).map((c) => { const [u, ...d] = c.trim().split(/\s+/); return [resolve(u, base), ...d].join(' '); }).join(', ');
  }
}

type SNode = { attributes?: Record<string, unknown>; childNodes?: SNode[] };
function cleanNode(n: SNode | undefined, base?: string): void {
  if (!n || typeof n !== 'object') return;
  cleanAttributes(n.attributes);
  absolutize(n.attributes, base);
  if (Array.isArray(n.childNodes)) n.childNodes.forEach((c) => cleanNode(c, base));
}

/** In-place cleanup of rrweb events: full snapshots (type 2), mutation adds and attribute changes (type 3, source 0). */
export function sanitizeEvents(events: unknown[], base?: string): void {
  for (const e of events as { type?: number; data?: any }[]) {
    if (e?.type === 2) cleanNode(e.data?.node, base);
    else if (e?.type === 3 && e.data?.source === 0) {
      for (const a of e.data.adds ?? []) cleanNode(a?.node, base);
      for (const a of e.data.attributes ?? []) { cleanAttributes(a?.attributes); absolutize(a?.attributes, base); }
    }
  }
}
