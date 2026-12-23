import type { BannerArgs, Choices, ConsentCfg } from './ctx.js';

// Precedence: dashboard style (inline --bg…) > the site's --pt-* CSS variables > colours read from the page (--a…) > defaults.
const CSS = `
:host{all:initial}
*{box-sizing:border-box}
.w{position:fixed;z-index:2147483647;left:0;right:0;bottom:0;display:flex;justify-content:center;padding:12px;pointer-events:none;
 --bg:var(--pt-bg,var(--abg,#fff));--fg:var(--pt-text,var(--afg,#000));--p:var(--pt-primary,var(--ap,#007C80));--pf:var(--pt-primary-text,var(--apf,#fff));
 --bd:var(--pt-border,color-mix(in srgb,var(--fg) 22%,var(--bg)));--r:var(--pt-radius,var(--ar,8px));font-family:var(--pt-font,var(--f,system-ui,-apple-system,"Segoe UI",sans-serif))}
.w.d{--abg:#1C1C1E;--afg:#fff;--ap:#3ED6D0;--apf:#000}
.w.bl{justify-content:flex-start}
.w.c{inset:0;align-items:center;background:rgb(0 0 0/.45);pointer-events:auto}
.b{pointer-events:auto;width:100%;max-width:720px;max-height:90vh;overflow:auto;background:var(--bg);color:var(--fg);border:1px solid var(--bd);border-radius:min(calc(var(--r) * 1.5),16px);padding:20px;box-shadow:0 8px 32px rgb(0 0 0/.2);font-size:15px;line-height:1.5}
.bl .b{max-width:380px}
h2{margin:0 0 8px;font-size:17px;font-weight:600}
p{margin:0 0 16px}
img{height:28px;margin-bottom:8px;display:block}
.r{display:flex;gap:8px;flex-wrap:wrap}
button{flex:1 1 140px;min-height:44px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;color:var(--pf);background:var(--p);border:2px solid var(--p);border-radius:var(--r)}
.m{pointer-events:auto;position:fixed;z-index:2147483646;left:16px;bottom:16px;flex:none;width:44px;height:44px;min-height:0;padding:10px;border-radius:50%;box-shadow:0 2px 10px rgb(0 0 0/.25)}
.m svg{display:block;width:100%;height:100%}
button:hover{filter:brightness(1.1)}
button:focus-visible,input:focus-visible{outline:3px solid var(--fg);outline-offset:2px}
.b{outline:0}
.l{margin:0 0 16px;padding:0;list-style:none;border-top:1px solid var(--bd)}
.l li{display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--bd)}
.l input{width:22px;height:22px;margin:2px 0 0;accent-color:var(--p);flex:none}
.l label{display:block;cursor:pointer}.l small{display:block;opacity:.85}
.l[hidden]{display:none}
.x{display:block;flex:none;min-height:24px;margin:12px 0 0;padding:0;font-size:13px;font-weight:400;background:none;border:0;color:inherit;text-decoration:underline;opacity:.85}
`;

/** [r, g, b] of a #rrggbb or a computed rgb()/rgba() colour; null when unknown or (almost) transparent. */
export const rgb = (c?: string | null): number[] | null => {
  const h = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c || '');
  if (h) return h.slice(1).map((x) => Number.parseInt(x, 16));
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(c || '');
  if (short) return short.slice(1).map((x) => Number.parseInt(x + x, 16));
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(c || '');
  if (!m || (m[4] !== undefined && Number.parseFloat(m[4]) / (m[4].endsWith('%') ? 100 : 1) < 0.5)) return null;
  return m.slice(1, 4).map(Number);
};
const lum = (c: number[]) => c.map((x) => { const v = x / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
/** Text colour with the better contrast on `c`: black and white are equally good at a relative luminance of about 0.179, not 0.4. Names (yellow) are resolved by the browser. */
export const onColor = (c: string) => {
  let v = rgb(c);
  if (!v && c && typeof document !== 'undefined') {
    try { const s = document.createElement('span'); s.style.color = c; document.body.append(s); v = rgb(getComputedStyle(s).color); s.remove(); } catch { /* keep white */ }
  }
  return v && lum(v) > 0.179 ? '#000' : '#fff';
};

/** Look of the host page (font, text and background colours, its first button) so the banner fits the site without settings. */
export function pageTheme(): Record<string, string> {
  const cs = (e: Element | null) => (e ? getComputedStyle(e) : null);
  const b = cs(document.body), out: Record<string, string> = {};
  if (!b) return out;
  if (b.fontFamily) out['--f'] = b.fontFamily;
  const bg = [document.body, document.documentElement].map((e) => cs(e)!.backgroundColor).find((c) => rgb(c));
  if (bg && rgb(b.color)) { out['--abg'] = bg; out['--afg'] = b.color; }
  const btn = [...document.querySelectorAll('button:not([disabled]),[role=button],a[class*=btn],a[class*=button],input[type=submit]')]
    .find((e) => !e.closest('[data-pt-consent],[data-pt-consent-manage]') && rgb(cs(e)!.backgroundColor) && cs(e)!.display !== 'none' && cs(e)!.visibility !== 'hidden');
  const p = btn ? cs(btn)!.backgroundColor : cs(document.querySelector('a[href]'))?.color;
  if (p && rgb(p)) { out['--ap'] = p; out['--apf'] = btn && rgb(cs(btn)!.color) ? cs(btn)!.color : onColor(p); }
  const r = btn && Number.parseFloat(cs(btn)!.borderTopLeftRadius);
  if (r !== undefined && r >= 0 && r < 40) out['--ar'] = r + 'px';
  return out;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: Node) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  parent?.appendChild(e);
  return e;
};
/** The browser's exact language (pt-BR), else its base one (pt), else another region of it (pt-PT), else English. */
const texts = (cfg: ConsentCfg) => {
  const lang = (navigator.language || 'en').toLowerCase(), base = lang.split('-')[0], keys = Object.keys(cfg.texts);
  const find = (ok: (k: string) => boolean) => keys.find((k) => ok(k.toLowerCase()));
  const key = find((k) => k === lang) ?? find((k) => k === base) ?? find((k) => k.split('-')[0] === base) ?? 'en';
  return cfg.texts[key] ?? Object.values(cfg.texts)[0];
};

/** Themed wrapper inside a fresh Shadow DOM host. */
function themed(cfg: ConsentCfg, attr: string, cls: string) {
  // A colour the browser does not know would leave the banner transparent: it counts as not set.
  const color = (c?: string) => (c && window.CSS?.supports?.('color', c) !== false ? c : undefined);
  const st = { ...cfg.style, primary: color(cfg.style.primary), background: color(cfg.style.background), text: color(cfg.style.text) }, host = document.createElement('div');
  host.setAttribute(attr, '');
  const root = host.attachShadow({ mode: 'open' });
  const wrap = el('div', cls);
  const auto = pageTheme();
  for (const [k, v] of Object.entries(auto)) wrap.style.setProperty(k, v);
  if (!auto['--abg'] && !st.primary && !st.background && !st.text && matchMedia('(prefers-color-scheme: dark)').matches) wrap.classList.add('d');
  if (st.primary) { wrap.style.setProperty('--p', st.primary); wrap.style.setProperty('--pf', onColor(st.primary)); }
  if (st.background) wrap.style.setProperty('--bg', st.background);
  if (st.text) wrap.style.setProperty('--fg', st.text);
  if (st.font) wrap.style.setProperty('--f', st.font);
  root.append(el('style', '', CSS), wrap);
  return { host, root, wrap };
}
const mountHost = (host: HTMLElement, then?: () => void) => {
  const go = () => { document.body.appendChild(host); then?.(); };
  if (document.body) go(); else document.addEventListener('DOMContentLoaded', go, { once: true });
};

/** Small floating "Manage my cookies" button, so a choice can be changed or withdrawn at any time (FR-CMP-07). */
export function manage(cfg: ConsentCfg, onOpen: () => void): () => void {
  const t = texts(cfg);
  if (!t) return () => {};
  const { host, wrap } = themed(cfg, 'data-pt-consent-manage', 'w');
  const b = el('button', 'm', undefined, wrap);
  b.type = 'button';
  b.setAttribute('aria-label', t.manage); b.title = t.manage;
  // createElementNS rather than innerHTML: works on sites that enforce Trusted Types.
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'currentColor'); svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', 'M12 2a10 10 0 1 0 10 10 4 4 0 0 1-5-5 4 4 0 0 1-5-5Zm-3.5 8a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm6 4a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3Zm-5 3a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z');
  svg.append(path); b.append(svg);
  b.onclick = onOpen;
  mountHost(host);
  return () => host.remove();
}

/** Consent banner in a Shadow DOM, fixed-position overlay (no layout shift). Texts are set with textContent only. */
export function show({ cfg, current, onChoice, onClose }: BannerArgs): () => void {
  const t = texts(cfg);
  if (!t) { onClose(); return () => {}; } // no text for this language: nothing is shown, and the caller must not think a banner is open
  const pos = cfg.style.position ?? 'bottom';
  const { host, root, wrap } = themed(cfg, 'data-pt-consent', 'w' + (pos === 'center' ? ' c' : pos === 'bottom-left' ? ' bl' : ''));

  const box = el('div', 'b', undefined, wrap);
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', String(pos === 'center'));
  box.setAttribute('aria-labelledby', 'pt-t');
  box.setAttribute('aria-describedby', 'pt-d');
  box.tabIndex = -1;
  if (cfg.style.logo_url && /^(https:\/\/|\/(?![/\\]))/.test(cfg.style.logo_url)) { const i = el('img', '', undefined, box); i.src = cfg.style.logo_url; i.alt = ''; }
  el('h2', '', t.title, box).id = 'pt-t';
  el('p', '', t.body, box).id = 'pt-d';

  const checks: [string, HTMLInputElement][] = [];
  const list = el('ul', 'l', undefined, box);
  list.hidden = !current;
  for (const c of cfg.categories) {
    const li = el('li', '', undefined, list), cb = el('input', '', undefined, li);
    cb.type = 'checkbox'; cb.id = 'pt-' + c.key;
    cb.disabled = c.required || c.key === 'necessary';
    cb.checked = cb.disabled || !!current?.[c.key];
    const lab = el('label', '', undefined, li);
    lab.htmlFor = cb.id;
    el('strong', '', t.categories[c.key]?.label ?? c.key, lab);
    el('small', '', t.categories[c.key]?.description ?? '', lab);
    checks.push([c.key, cb]);
  }
  const row = el('div', 'r', undefined, box);
  const btn = (label: string, fn: () => void) => { const b = el('button', '', label, row); b.type = 'button'; b.onclick = fn; return b; };
  const choose = (all: boolean | null, x?: boolean) => close(Object.fromEntries(checks.map(([k, cb]) => [k, all === null ? cb.checked : all || cb.disabled])) as Choices, x);
  btn(t.reject_all, () => choose(false));
  const custom = btn(current ? t.save : t.customize, () => {
    if (!list.hidden) return choose(null);
    list.hidden = false; custom.textContent = t.save; custom.setAttribute('aria-expanded', 'true');
  });
  custom.setAttribute('aria-expanded', String(!list.hidden));
  btn(t.accept_all, () => choose(true));
  // Exempt measurement on: it goes on after "Reject all", so the visitor gets their own way to refuse it (outside the row: smaller, after the equal buttons).
  if (cfg.exempt_analytics && t.refuse_measurement) { const x = el('button', 'x', t.refuse_measurement, box); x.type = 'button'; x.onclick = () => choose(false, true); }

  const opener = document.activeElement as HTMLElement | null;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let done = false;
  function close(c?: Choices, x?: boolean) {
    if (done) return;
    done = true;
    try { if (c) onChoice(c, x); } catch { /* the site's code must not leave the banner on screen: it would block the page */ } // applied at once; only the fade-out is deferred
    let ended = false;
    const end = () => { if (ended) return; ended = true; host.remove(); opener?.focus?.(); onClose(); };
    if (reduced || !box.animate) return end();
    box.animate({ opacity: [1, 0] }, { duration: 150, easing: 'ease-in' }).onfinish = end;
    setTimeout(end, 300); // onfinish never fires in a tab hidden mid-fade

  }
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return close(); // closing without a choice records nothing: silence = refusal
    if (e.key !== 'Tab' || pos !== 'center') return;
    const f = [...root.querySelectorAll<HTMLElement>('input:not(:disabled),button')];
    const n = f[(f.indexOf(root.activeElement as HTMLElement) + (e.shiftKey ? -1 : 1) + f.length) % f.length];
    e.preventDefault(); n.focus();
  });

  mountHost(host, () => {
    box.focus({ preventScroll: true });
    if (!reduced && box.animate) box.animate({ opacity: [0, 1], transform: ['translateY(16px)', 'translateY(0)'] }, { duration: 250, easing: 'ease-out' });
  });
  return () => close();
}
