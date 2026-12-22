// Pure helpers for the consent screens: validation (mirrors apps/server/src/consent/consent.lib.ts), colours, acceptance stats.
import type { BannerText, ConsentCategory, ConsentContent, ConsentLogRow, ConsentSettings, ConsentState } from '../../core/api-product';

export const CATEGORY_KEYS: ConsentCategory[] = ['necessary', 'analytics', 'replay', 'personalization', 'marketing'];
export const TEXT_FIELDS = ['title', 'body', 'accept_all', 'reject_all', 'customize', 'save', 'manage'] as const;
export const MAX_VALIDITY_DAYS = 395;
/** Longest event retention with exempt measurement on (EXEMPT_MAX_EVENTS_DAYS in apps/server/src/consent/consent.lib.ts). */
export const EXEMPT_MAX_EVENTS_DAYS = 760;

/**
 * What the server adds to the banner it serves (servedTexts in apps/server/src/consent/consent.lib.ts), for a faithful preview:
 * {days} replaced by the validity and, with exempt measurement on, the note saying what goes on without consent and the label of the
 * banner's own refusal control. Banner texts, not interface texts: they are in the visitor's language, so they live here, not in i18n.
 */
export const EXEMPT_NOTE: Record<string, string> = {
  fr: 'Une mesure d’audience limitée fonctionne sans votre accord et continue si vous refusez : pages vues, clics et défilement, sans rien écrire dans votre navigateur et sans enregistrer votre navigation. Vous pouvez la refuser aussi.',
  en: 'A limited audience measurement runs without your consent and continues if you refuse: pages viewed, clicks and scrolling, without writing anything in your browser or recording your browsing. You can refuse it too.',
};
export const REFUSE_MEASUREMENT: Record<string, string> = { fr: 'Refuser aussi la mesure d’audience', en: 'Also refuse audience measurement' };
export function servedText(t: BannerText, lang: string, s: Pick<ConsentSettings, 'exempt_analytics' | 'validity_days'>): BannerText {
  const base = lang.slice(0, 2), note = EXEMPT_NOTE[base] ?? EXEMPT_NOTE['en'];
  const body = (t.body ?? '').replaceAll('{days}', String(s.validity_days || 180));
  return {
    ...t,
    body: s.exempt_analytics && !body.includes(note) ? `${body} ${note}` : body,
    refuse_measurement: s.exempt_analytics ? (t.refuse_measurement?.trim() || REFUSE_MEASUREMENT[base] || REFUSE_MEASUREMENT['en']) : undefined,
  };
}
/** A body written before {days} existed, that announces a fixed duration ("6 mois", "6 months"): it no longer follows the validity. */
export const fixedDuration = (body: string | undefined): boolean => !!body && !body.includes('{days}') && /\b\d+\s*(mois|months?|jours|days)\b/i.test(body);
const COLOR = /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i;
const FONT = /^[\w ,'"-]{1,100}$/;
const HEX6 = /^#[0-9a-f]{6}$/i;

/** A colour the server accepts and the browser knows ("tealish" has the shape of a name, and would leave the banner transparent). */
export const isColor = (c: string): boolean => COLOR.test(c) && (typeof CSS === 'undefined' || CSS.supports?.('color', c) !== false);
export const isHex6 = (c?: string): boolean => HEX6.test(c ?? '');
const lum = (c: string) => [1, 3, 5].map((i) => { const v = Number.parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);

/** #rrggbb of any opaque colour (short hex, name, rgb()), as the browser reads it; null when it cannot tell. */
export function toHex(c: string): string | null {
  if (isHex6(c)) return c;
  if (!isColor(c)) return null;
  const x = typeof document === 'undefined' ? null : document.createElement('canvas').getContext?.('2d');
  if (!x) return null;
  x.fillStyle = c;
  return isHex6(x.fillStyle) ? x.fillStyle : null;
}

/** Text colour on the primary button: same rule and threshold as onColor() of the SDK banner (black and white contrast equally at a luminance of 0.179). */
export const onPrimary = (primary: string): string => { const h = toHex(primary); return h && lum(h) > 0.179 ? '#000' : '#fff'; };

/** WCAG contrast ratio of two #rrggbb colours, null if either is not a 6-digit hex. */
export function contrast(a?: string, b?: string): number | null {
  if (!isHex6(a) || !isHex6(b)) return null;
  const [x, y] = [lum(a!), lum(b!)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Field errors keyed `validity`, `style.primary`, `texts.fr.title`, `texts.en.categories.analytics`... (values are i18n codes). */
export function validateContent(c: ConsentContent): Record<string, string> {
  const e: Record<string, string> = {};
  const s = c.settings;
  if (!Number.isInteger(s.validity_days) || s.validity_days < 1 || s.validity_days > MAX_VALIDITY_DAYS) e['validity'] = 'validity';
  for (const k of ['primary', 'background', 'text'] as const) if (s.style[k] && !isColor(s.style[k]!)) e[`style.${k}`] = 'color';
  if (s.style.font && !FONT.test(s.style.font)) e['style.font'] = 'font';
  if (s.style.logo_url && !/^https:\/\/[^\s"'<>()]+$/i.test(s.style.logo_url)) e['style.logo'] = 'url';
  for (const lang of ['fr', 'en']) {
    const t = c.texts[lang];
    for (const f of TEXT_FIELDS) if (!t?.[f]?.trim() || t[f].length > (f === 'body' ? 3000 : 200)) e[`texts.${lang}.${f}`] = 'text';
    if ((t?.refuse_measurement?.length ?? 0) > 200) e[`texts.${lang}.refuse_measurement`] = 'text';
    for (const cat of c.categories) {
      const x = t?.categories?.[cat.key];
      if (x && (!x.label.trim() || !x.description.trim())) e[`texts.${lang}.categories.${cat.key}`] = 'text';
    }
  }
  return e;
}

export interface CategoryStat { key: string; accepted: number; refused: number; rate: number }
export interface ConsentStats { decisions: number; acceptAll: number; refuseAll: number; categories: CategoryStat[] }

/** Categories a visitor could choose: those of the banner version they answered. Unknown version: those the entry itself speaks of. */
export const offered = (r: ConsentLogRow, versions: ConsentState['versions']): string[] => {
  const v = versions.find((x) => x.version === r.policyVersion)?.categories;
  return CATEGORY_KEYS.filter((k) => k !== 'necessary' && (v ? v.includes(k) : k in r.choices));
};

/** Counts the latest decision of each visitor (`rows` newest first, as the API returns them); withdraw rows count as refusals. A category their banner did not offer counts neither way. */
export function acceptanceStats(rows: ConsentLogRow[], versions: ConsentState['versions'] = []): ConsentStats {
  const latest = new Map<string, ConsentLogRow>();
  for (const r of rows) if (!latest.has(r.consentId)) latest.set(r.consentId, r);
  const cats = CATEGORY_KEYS.filter((k) => k !== 'necessary').map((key) => ({ key, accepted: 0, refused: 0, rate: 0 }));
  let acceptAll = 0, refuseAll = 0;
  for (const r of latest.values()) {
    const keys = offered(r, versions), ok = keys.map((k) => !!r.choices[k]);
    for (const c of cats) if (keys.includes(c.key)) { if (r.choices[c.key]) c.accepted++; else c.refused++; }
    if (!keys.length) continue;
    if (ok.every(Boolean)) acceptAll++;
    if (!ok.some(Boolean)) refuseAll++;
  }
  for (const c of cats) c.rate = c.accepted + c.refused ? c.accepted / (c.accepted + c.refused) : 0;
  return { decisions: latest.size, acceptAll, refuseAll, categories: cats.filter((c) => c.accepted + c.refused) };
}

export const withCategory = (c: ConsentContent, key: ConsentCategory, on: boolean): ConsentContent => ({
  ...c, categories: on ? (c.categories.some((x) => x.key === key) ? c.categories : [...c.categories, { key, required: false }]) : c.categories.filter((x) => x.key !== key || key === 'necessary'),
});

/** Order categories canonically so the diff against the server copy stays stable. */
export const normalized = (c: ConsentContent): string =>
  JSON.stringify({ ...c, categories: [...c.categories].sort((a, b) => CATEGORY_KEYS.indexOf(a.key) - CATEGORY_KEYS.indexOf(b.key)) });
