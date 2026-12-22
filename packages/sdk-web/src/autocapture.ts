import { bucket, selector } from './util.js';

type Capture = (name: string, props: Record<string, unknown>) => void;
const CLICKABLE = 'a[href],button,summary,[role=button],[data-pt-event]';
const ERROR_CLICK_MS = 1000; // an error this soon after a click is attributed to it (FR-RPW-14)

/** Clicks: $autocapture (heatmaps, data-pt-event), $rageclick, $deadclick, $errorclick. Never records text.
 *  Returns the hook the error capture calls with each $error's fingerprint/type. */
export function installClicks(capture: Capture, onNav: (cb: () => void) => void, o: { frustration: boolean }): (err: Record<string, unknown>) => void {
  let pending: Record<string, unknown> | undefined;
  const clickOk = bucket(500, 2e3); // 500 at once, then one every 2 s: protects the quota of chatty pages without ending the capture of a long-lived SPA
  let recent: { t: number; x: number; y: number }[] = [], navigated = false;
  onNav(() => { navigated = true; });
  addEventListener('pagehide', () => { navigated = true; });

  addEventListener('click', (e) => {
    const t = e.target;
    if (!e.isTrusted || !(t instanceof Element) || t.closest('[data-pt-block],[data-pt-consent],[data-pt-consent-manage]') || !clickOk()) return;
    // Document coordinates, except inside an element fixed to the viewport: it does not move with the scroll and sits at its
    // top-of-page place in the heatmap background, so its viewport coordinates are its document ones there.
    const fixed = inFixed(t), sel = selector(t), x = Math.round(e.clientX + (fixed ? 0 : scrollX)), y = Math.round(e.clientY + (fixed ? 0 : scrollY));
    const d = document.documentElement;
    const marked = t.closest('[data-pt-event]')?.getAttribute('data-pt-event');
    const pos = { selector: sel, x, y, doc_w: d.scrollWidth, doc_h: d.scrollHeight };
    capture('$autocapture', { ...pos, tag: t.tagName.toLowerCase(), pt_event: marked || undefined });
    if (marked) capture(marked.slice(0, 100), { selector: sel });
    if (!o.frustration) return;

    const now = e.timeStamp || Date.now();
    pending = pos;
    setTimeout(() => { if (pending === pos) pending = undefined; }, ERROR_CLICK_MS);
    recent = recent.filter((c) => now - c.t < 1000 && Math.hypot(c.x - x, c.y - y) < 30);
    recent.push({ t: now, x, y });
    if (recent.length >= 3) { capture('$rageclick', { ...pos, count: recent.length }); recent = []; }

    const a = t.closest(CLICKABLE);
    if (!a || a.closest('a[target=_blank],a[download]') || /^(mailto|tel|#)/.test(a.getAttribute('href') || '')) return; // mailto/tel open another app, "#" only scrolls
    navigated = false;
    let mutated = false;
    const mo = new MutationObserver(() => { mutated = true; });
    mo.observe(d, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(() => { mo.disconnect(); if (!mutated && !navigated) capture('$deadclick', pos); }, 1000);
  }, { capture: true, passive: true });
  return (err) => { if (pending) { capture('$errorclick', { ...pending, ...err }); pending = undefined; } };
}

/** Fixed to the viewport: a transform, filter, perspective, contain or will-change on an ancestor of the fixed element makes
 *  that ancestor its containing block, and it then scrolls with the document. */
function inFixed(el: Element | null): boolean {
  let fixed = false;
  for (; el && el !== document.documentElement; el = el.parentElement) {
    const s = getComputedStyle(el);
    if (fixed && ([s.transform, s.perspective, s.filter, (s as any).backdropFilter].some((v) => v && v !== 'none') || /paint|layout|strict|content/.test(s.contain) || /transform|perspective|filter/.test(s.willChange))) fixed = false;
    if (s.position === 'fixed') fixed = true;
  }
  return fixed;
}

/**
 * One $scroll_depth per page view (heatmaps, FR-RPW-15): max depth as % of document height. A tab that goes to the background is
 * reported at once (it may never come back: mobile browsers kill it without pagehide); if the reader returns and goes deeper, the
 * next report (`resumed: true`) carries the new max, and nothing is sent again while the max has not grown.
 * `pageUrl` = URL of the current page view: on popstate the browser has already moved to the next page when the hook runs, so the
 * report of the page left uses it and the last measures, never the live location / document.
 */
export function installScroll(capture: Capture, onNav: (cb: (popped?: boolean) => void) => void, pageUrl: () => string | undefined) {
  let max = 0, sent = -1, raf = 0, seen = false; // sent: max of the last report of this page view (-1: none); seen: a sample of the current page exists
  const pct = () => {
    const d = document.documentElement, h = Math.max(d.scrollHeight, 1);
    return Math.min(100, Math.round(((scrollY + d.clientHeight) / h) * 100));
  };
  let h = 0, vh = 0; // last measured document / viewport heights of this page
  const measure = () => { raf = 0; seen = true; const d = document.documentElement; max = Math.max(max, pct()); h = d.scrollHeight; vh = d.clientHeight; };
  const report = (leaving = false) => {
    if (!leaving) measure(); // still on the page (pagehide, hidden tab, before pushState); after popstate it may be the next page's
    if (max <= sent) return;
    const url = pageUrl(), resumed = sent >= 0;
    sent = max;
    capture('$scroll_depth', { max_pct: max, doc_h: h, viewport_h: vh, ...(url ? { url } : {}), ...(resumed ? { resumed } : {}) });
  };
  addEventListener('scroll', () => { raf ||= requestAnimationFrame(measure); }, { passive: true });
  addEventListener('pagehide', () => report());
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && report());
  measure();
  // pushState / replaceState: the hook runs before the URL changes, so the page left is measured now (a scroll still waiting for
  // its frame counts). popstate: the browser has already moved, so the last sample of the page left is used, if it has one.
  onNav((popped) => {
    cancelAnimationFrame(raf);
    report(popped && seen);
    sent = -1; max = 0; seen = false;
    raf = requestAnimationFrame(measure); // first screen of the next page
  });
}
