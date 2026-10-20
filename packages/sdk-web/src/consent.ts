import type { BannerArgs, Choices } from './ctx.js';

const CSS = `
:host{all:initial}
*{box-sizing:border-box}
.w{position:fixed;z-index:2147483647;left:0;right:0;bottom:0;display:flex;justify-content:center;padding:12px;pointer-events:none;
 --bg:hsl(210 20% 98%);--fg:hsl(200 18% 20%);--p:#004D40;--pf:#fff;--bd:hsl(200 12% 80%);font-family:var(--f,system-ui,-apple-system,"Segoe UI",sans-serif)}
.w.d{--bg:hsl(200 18% 16%);--fg:hsl(210 20% 94%);--p:hsl(162 65% 42%);--pf:hsl(200 18% 10%);--bd:hsl(200 12% 30%)}
.w.bl{justify-content:flex-start}
.w.c{inset:0;align-items:center;background:rgb(0 0 0/.45);pointer-events:auto}
.b{pointer-events:auto;width:100%;max-width:720px;max-height:90vh;overflow:auto;background:var(--bg);color:var(--fg);border:1px solid var(--bd);border-radius:12px;padding:20px;box-shadow:0 8px 32px rgb(0 0 0/.2);font-size:15px;line-height:1.5}
.bl .b{max-width:380px}
h2{margin:0 0 8px;font-size:17px;font-weight:600}
p{margin:0 0 16px}
img{height:28px;margin-bottom:8px;display:block}
.r{display:flex;gap:8px;flex-wrap:wrap}
button{flex:1 1 140px;min-height:44px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;color:var(--pf);background:var(--p);border:2px solid var(--p);border-radius:8px}
button:hover{filter:brightness(1.1)}
button:focus-visible,input:focus-visible,.b:focus-visible{outline:3px solid var(--fg);outline-offset:2px}
.l{margin:0 0 16px;padding:0;list-style:none;border-top:1px solid var(--bd)}
.l li{display:flex;gap:12px;align-items:flex-start;padding:10px 0;border-bottom:1px solid var(--bd)}
.l input{width:22px;height:22px;margin:2px 0 0;accent-color:var(--p);flex:none}
.l label{display:block;cursor:pointer}.l small{display:block;opacity:.85}
.l[hidden]{display:none}
`;

const hex = (c?: string) => /^#[0-9a-f]{6}$/i.test(c || '');
const lum = (c: string) => [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);

/** Consent banner in a Shadow DOM, fixed-position overlay (no layout shift). Texts are set with textContent only. */
export function show({ cfg, current, onChoice, onClose }: BannerArgs): () => void {
  const lang = (navigator.language || 'en').slice(0, 2);
  const t = cfg.texts[lang] ?? cfg.texts.en ?? Object.values(cfg.texts)[0];
  if (!t) return () => {};
  const st = cfg.style, pos = st.position ?? 'bottom';
  const host = document.createElement('div');
  host.setAttribute('data-pt-consent', '');
  const root = host.attachShadow({ mode: 'open' });
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string, parent?: Node) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    parent?.appendChild(e);
    return e;
  };
  const wrap = el('div', 'w' + (pos === 'center' ? ' c' : pos === 'bottom-left' ? ' bl' : ''));
  if (!st.primary && !st.background && !st.text && matchMedia('(prefers-color-scheme: dark)').matches) wrap.classList.add('d');
  if (st.primary) { wrap.style.setProperty('--p', st.primary); wrap.style.setProperty('--pf', hex(st.primary) && lum(st.primary) > 0.4 ? '#000' : '#fff'); }
  if (st.background) wrap.style.setProperty('--bg', st.background);
  if (st.text) wrap.style.setProperty('--fg', st.text);
  if (st.font) wrap.style.setProperty('--f', st.font);

  const box = el('div', 'b', undefined, wrap);
  box.setAttribute('role', 'dialog');
  box.setAttribute('aria-modal', String(pos === 'center'));
  box.setAttribute('aria-labelledby', 'pt-t');
  box.setAttribute('aria-describedby', 'pt-d');
  box.tabIndex = -1;
  if (st.logo_url && /^(https:|\/)/.test(st.logo_url)) { const i = el('img', '', undefined, box); i.src = st.logo_url; i.alt = ''; }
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
  const choose = (all: boolean | null) => close(Object.fromEntries(checks.map(([k, cb]) => [k, all === null ? cb.checked : all || cb.disabled])) as Choices);
  btn(t.reject_all, () => choose(false));
  const custom = btn(current ? t.save : t.customize, () => {
    if (!list.hidden) return choose(null);
    list.hidden = false; custom.textContent = t.save; custom.setAttribute('aria-expanded', 'true');
  });
  custom.setAttribute('aria-expanded', String(!list.hidden));
  btn(t.accept_all, () => choose(true));

  const opener = document.activeElement as HTMLElement | null;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let done = false;
  function close(c?: Choices) {
    if (done) return;
    done = true;
    if (c) onChoice(c); // applied at once; only the fade-out is deferred
    const end = () => { host.remove(); opener?.focus?.(); onClose(); };
    if (reduced || !box.animate) return end();
    box.animate({ opacity: [1, 0] }, { duration: 150, easing: 'ease-in' }).onfinish = end;
  }
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return close(); // closing without a choice records nothing: silence = refusal
    if (e.key !== 'Tab' || pos !== 'center') return;
    const f = [...root.querySelectorAll<HTMLElement>('input:not(:disabled),button')];
    const n = f[(f.indexOf(root.activeElement as HTMLElement) + (e.shiftKey ? -1 : 1) + f.length) % f.length];
    e.preventDefault(); n.focus();
  });

  root.append(el('style', '', CSS), wrap);
  const mount = () => {
    document.body.appendChild(host);
    box.focus({ preventScroll: true });
    if (!reduced && box.animate) box.animate({ opacity: [0, 1], transform: ['translateY(16px)', 'translateY(0)'] }, { duration: 250, easing: 'ease-out' });
  };
  if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });
  return () => close();
}
