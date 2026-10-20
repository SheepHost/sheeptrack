import { selector } from './util.js';

type Capture = (name: string, props: Record<string, unknown>) => void;
const CLICKABLE = 'a[href],button,summary,[role=button],[data-pt-event]';
const MAX_CLICKS = 500; // per page load, protects the quota of chatty pages

/** Clicks: $autocapture (heatmaps, data-pt-event), $rageclick, $deadclick. Never records text. */
export function installClicks(capture: Capture, onNav: (cb: () => void) => void, o: { frustration: boolean }) {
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
}
