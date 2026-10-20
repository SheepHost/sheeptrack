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

type SNode = { attributes?: Record<string, unknown>; childNodes?: SNode[] };
function cleanNode(n: SNode | undefined): void {
  if (!n || typeof n !== 'object') return;
  cleanAttributes(n.attributes);
  if (Array.isArray(n.childNodes)) n.childNodes.forEach(cleanNode);
}

/** In-place cleanup of rrweb events: full snapshots (type 2), mutation adds and attribute changes (type 3, source 0). */
export function sanitizeEvents(events: unknown[]): void {
  for (const e of events as { type?: number; data?: any }[]) {
    if (e?.type === 2) cleanNode(e.data?.node);
    else if (e?.type === 3 && e.data?.source === 0) {
      for (const a of e.data.adds ?? []) cleanNode(a?.node);
      for (const a of e.data.attributes ?? []) cleanAttributes(a?.attributes);
    }
  }
}
