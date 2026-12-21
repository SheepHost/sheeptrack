// Defense in depth for SEC-07: the replay iframe is already sandboxed without allow-scripts and CSP blocks inline
// script, but we also strip anything executable from recorded data before it reaches the DOM.

const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'data', 'poster', 'background']);
const BAD_URL = /^(?:javascript|vbscript|data:text\/html)/i;

// Resource hints (prefetch, preconnect, ...) make the browser contact a host without any CSP check, and a meta refresh
// navigates the replay away from the recording. Neither is needed to show the page, so they are dropped from recorded data.
const HINT_REL = /(?:^|\s)(?:prefetch|preload|preconnect|dns-prefetch|prerender|modulepreload)(?:\s|$)/i;
const REFRESH = /^\s*[\d.]*\s*[;,]?\s*url\s*=/i;

export function cleanAttributes(attrs: Record<string, unknown> | undefined): void {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    const name = k.toLowerCase();
    if (name === 'ping' || name === 'http-equiv' || (name === 'rel' && typeof v === 'string' && HINT_REL.test(v)) || (name === 'content' && typeof v === 'string' && REFRESH.test(v))) { delete attrs[k]; continue; }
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
    if (v.startsWith('#')) continue; // an id of the recorded document itself (<use href="#icon">): resolved, it would point at another page
    if (RESOLVED.has(name)) attrs[k] = resolve(v, base);
    else if (name === 'srcset') attrs[k] = decode(v).split(/,\s+/).map((c) => { const [u, ...d] = c.trim().split(/\s+/); return [resolve(u, base), ...d].join(' '); }).join(', ');
  }
}

type SNode = { id?: number; tagName?: string; attributes?: Record<string, unknown>; childNodes?: SNode[] };
/** A canvas snapshot found in recorded data (`rr_dataURL`), removed from the node so rrweb never loads it itself. */
export type CanvasSnapshot = (event: object, id: number, dataUrl: unknown) => void;

/** Attribute map of recorded data: only a plain object is inspected (recorded data is untrusted, whatever its type says). */
const attrMap = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** Real pages are a few dozen levels deep; recorded data is untrusted, and a 100 000-level chain would overflow the stack of the player. */
export const MAX_DEPTH = 500;

function cleanNode(n: SNode | undefined, base?: string, canvas?: (id: number, url: unknown) => void, depth = 0): void {
  if (!n || typeof n !== 'object') return;
  const attrs = attrMap(n.attributes);
  cleanAttributes(attrs);
  absolutize(attrs, base);
  // A stylesheet rrweb could not inline is loaded from the recorded site. The player's origin would fail that site's CORS check
  // (crossorigin), and SRI requires CORS (integrity): either one blocks the sheet (#79).
  if (attrs && typeof n.tagName === 'string' && n.tagName.toLowerCase() === 'link') { delete attrs.crossorigin; delete attrs.integrity; }
  if (attrs && 'rr_dataURL' in attrs) {
    // Canvas content is painted by CanvasPainter after strict validation; rrweb would load any URL through an <img>.
    if (typeof n.tagName === 'string' && n.tagName.toLowerCase() === 'canvas' && typeof n.id === 'number') canvas?.(n.id, attrs.rr_dataURL);
    delete attrs.rr_dataURL;
  }
  if (Array.isArray(n.childNodes)) {
    // Past the limit the children are cut, never passed on unsanitised.
    if (depth >= MAX_DEPTH) n.childNodes = [];
    else n.childNodes.forEach((c) => cleanNode(c, base, canvas, depth + 1));
  }
}

/**
 * In-place cleanup of rrweb events: full snapshots (type 2), mutation adds and attribute changes (type 3, source 0).
 * `onCanvas` receives the canvas snapshots taken out of them, keyed by their event.
 */
export function sanitizeEvents(events: unknown[], base?: string, onCanvas?: CanvasSnapshot): void {
  for (const e of events as { type?: number; data?: any }[]) {
    const canvas = onCanvas && ((id: number, url: unknown) => onCanvas(e, id, url));
    if (e?.type === 2) cleanNode(e.data?.node, base, canvas);
    else if (e?.type === 3 && e.data?.source === 0) {
      for (const a of Array.isArray(e.data.adds) ? e.data.adds : []) cleanNode(a?.node, base, canvas);
      for (const a of Array.isArray(e.data.attributes) ? e.data.attributes : []) {
        const attrs = attrMap(a?.attributes);
        cleanAttributes(attrs); absolutize(attrs, base); if (attrs) delete attrs.rr_dataURL;
      }
    }
  }
}
