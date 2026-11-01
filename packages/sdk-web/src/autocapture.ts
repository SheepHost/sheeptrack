import { selector } from './util.js';

type Capture = (name: string, props: Record<string, unknown>) => void;
const CLICKABLE = 'a[href],button,summary,[role=button],[data-pt-event]';
const ERROR_CLICK_MS = 1000; // an error this soon after a click is attributed to it (FR-RPW-14)
const MAX_CLICKS = 500; // per page load, protects the quota of chatty pages

/** Clicks: $autocapture (heatmaps, data-pt-event), $rageclick, $deadclick, $errorclick. Never records text.
 *  Returns the hook the error capture calls with each $error's fingerprint/type. */
export function installClicks(capture: Capture, onNav: (cb: () => void) => void, o: { frustration: boolean }): (err: Record<string, unknown>) => void {
  let pending: Record<string, unknown> | undefined;
  let n = 0, recent: { t: number; x: number; y: number }[] = [], navigated = false;
  onNav(() => { navigated = true; });
  addEventListener('pagehide', () => { navigated = true; });

  addEventListener('click', (e) => {
    const t = e.target;
    if (!e.isTrusted || !(t instanceof Element) || n++ >= MAX_CLICKS || t.closest('[data-pt-block]')) return;
    const sel = selector(t), x = Math.round(e.clientX + scrollX), y = Math.round(e.clientY + scrollY);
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
    if (!a || a.closest('a[target=_blank],a[download]') || /^(mailto|tel):/.test(a.getAttribute('href') || '')) return;
    navigated = false;
    let mutated = false;
    const mo = new MutationObserver(() => { mutated = true; });
    mo.observe(d, { subtree: true, childList: true, attributes: true, characterData: true });
    setTimeout(() => { mo.disconnect(); if (!mutated && !navigated) capture('$deadclick', pos); }, 1000);
  }, { capture: true, passive: true });
  return (err) => { if (pending) { capture('$errorclick', { ...pending, ...err }); pending = undefined; } };
}

/** One $scroll_depth per page view (heatmaps, FR-RPW-15): max depth as % of document height. */
export function installScroll(capture: Capture, onNav: (cb: () => void) => void) {
  let max = 0, sent = false, raf = 0;
  const pct = () => {
    const d = document.documentElement, h = Math.max(d.scrollHeight, 1);
    return Math.min(100, Math.round(((scrollY + d.clientHeight) / h) * 100));
  };
  const measure = () => { raf = 0; max = Math.max(max, pct()); };
  const report = () => {
    if (sent) return;
    sent = true;
    const d = document.documentElement;
    capture('$scroll_depth', { max_pct: Math.max(max, pct()), doc_h: d.scrollHeight, viewport_h: d.clientHeight });
  };
  addEventListener('scroll', () => { raf ||= requestAnimationFrame(measure); }, { passive: true });
  addEventListener('pagehide', report);
  addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && report());
  onNav(() => { report(); sent = false; max = 0; });
}
