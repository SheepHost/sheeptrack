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
  de: 'Eine eingeschränkte Reichweitenmessung läuft ohne Ihre Einwilligung und auch dann weiter, wenn Sie ablehnen: aufgerufene Seiten, Klicks und Scrollen, ohne etwas in Ihrem Browser zu speichern und ohne Ihre Navigation aufzuzeichnen. Sie können auch diese ablehnen.',
  es: 'Una medición de audiencia limitada funciona sin su consentimiento y continúa aunque lo rechace todo: páginas vistas, clics y desplazamiento, sin escribir nada en su navegador y sin grabar su navegación. También puede rechazarla.',
  it: 'Una misurazione del pubblico limitata funziona senza il tuo consenso e continua se rifiuti: pagine viste, clic e scorrimento, senza scrivere nulla nel tuo browser e senza registrare la tua navigazione. Puoi rifiutare anche questa.',
  nl: 'Een beperkte bezoekersmeting werkt zonder uw toestemming en gaat door als u weigert: bekeken pagina’s, klikken en scrollen, zonder iets in uw browser op te slaan en zonder uw navigatie op te nemen. U kunt die ook weigeren.',
  pt: 'Uma medição de audiência limitada funciona sem o seu consentimento e continua se recusar: páginas vistas, cliques e deslocamento, sem escrever nada no seu navegador e sem gravar a sua navegação. Também a pode recusar.',
  pl: 'Ograniczony pomiar oglądalności działa bez Twojej zgody i trwa nadal, jeśli odmówisz: wyświetlone strony, kliknięcia i przewijanie, bez zapisywania czegokolwiek w Twojej przeglądarce i bez nagrywania Twojej nawigacji. Możesz odrzucić także ten pomiar.',
};
export const REFUSE_MEASUREMENT: Record<string, string> = {
  fr: 'Refuser aussi la mesure d’audience', en: 'Also refuse audience measurement', de: 'Auch die Reichweitenmessung ablehnen', es: 'Rechazar también la medición de audiencia',
  it: 'Rifiuta anche la misurazione del pubblico', nl: 'Ook de bezoekersmeting weigeren', pt: 'Recusar também a medição de audiência', pl: 'Odrzuć także pomiar oglądalności',
};
/** Dropped from the replay description when the project records form fields as typed (MASK_SENTENCES on the server). */
export const MASK_SENTENCES = [
  ' Les champs de saisie sont masqués.', ' Form fields are masked.', ' Eingabefelder werden maskiert.', ' Los campos de formulario se ocultan.',
  ' I campi dei moduli sono mascherati.', ' Formuliervelden worden afgeschermd.', ' Os campos de formulário são ocultados.', ' Pola formularzy są maskowane.',
];
export function servedText(t: BannerText, lang: string, s: Pick<ConsentSettings, 'exempt_analytics' | 'validity_days'>, maskInputs = true): BannerText {
  const base = lang.slice(0, 2), note = EXEMPT_NOTE[base] ?? EXEMPT_NOTE['en'];
  const body = (t.body ?? '').replaceAll('{days}', String(s.validity_days || 180));
  const replay = t.categories?.replay;
  return {
    ...t,
    body: s.exempt_analytics && !body.includes(note) ? `${body} ${note}` : body,
    categories: !maskInputs && replay ? { ...t.categories, replay: { ...replay, description: MASK_SENTENCES.reduce((d, m) => d.replace(m, ''), replay.description) } } : t.categories,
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
  for (const lang of new Set(['fr', 'en', ...Object.keys(c.texts)])) {
    const t = c.texts[lang];
    for (const f of TEXT_FIELDS) if (!t?.[f]?.trim() || t[f].length > (f === 'body' ? 3000 : 200)) e[`texts.${lang}.${f}`] = 'text';
    if ((t?.refuse_measurement?.length ?? 0) > 200) e[`texts.${lang}.refuse_measurement`] = 'text';
    for (const cat of c.categories) {
      const x = t?.categories?.[cat.key];
      if (x && (!x.label.trim() || !x.description.trim() || x.label.length > 200 || x.description.length > 1000)) e[`texts.${lang}.categories.${cat.key}`] = 'text';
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

// ---------- banner languages ----------

export const MAX_LANGUAGES = 20;
/** As the server: "de", "pt-BR". */
export const LANGUAGE_CODE = /^[a-z]{2}(-[A-Za-z]{2})?$/;
export const isReference = (lang: string): boolean => lang === 'fr' || lang === 'en';
export const emptyText = (): BannerText => ({ title: '', body: '', accept_all: '', reject_all: '', customize: '', save: '', manage: '', categories: {} });

/** French and English first, then the others by code. */
export const languagesOf = (c: ConsentContent | null): string[] =>
  ['fr', 'en', ...Object.keys(c?.texts ?? {}).filter((l) => !isReference(l)).sort()];

/** Short fingerprint (FNV-1a) of the French and English texts of the offered categories: another language "follows" one of these. */
export function fingerprint(fr: BannerText | undefined, en: BannerText | undefined, categories: ConsentContent['categories']): string {
  const keys = CATEGORY_KEYS.filter((k) => categories.some((c) => c.key === k));
  const s = JSON.stringify([fr, en].map((t) => [...TEXT_FIELDS.map((f) => t?.[f] ?? ''), t?.refuse_measurement?.trim() ?? '', ...keys.map((k) => [t?.categories[k]?.label ?? '', t?.categories[k]?.description ?? ''])]));
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}
export const contentFingerprint = (c: ConsentContent): string => fingerprint(c.texts['fr'], c.texts['en'], c.categories);

export interface LanguageProblem { lang: string; empty: boolean; outdated: boolean }
/** Languages with a text missing, or written from French and English texts that changed since. */
export function languageProblems(c: ConsentContent): LanguageProblem[] {
  const now = contentFingerprint(c);
  return languagesOf(c).map((lang) => {
    const t = c.texts[lang];
    const empty = TEXT_FIELDS.some((f) => !t?.[f]?.trim()) || c.categories.some((x) => !t?.categories[x.key]?.label.trim() || !t.categories[x.key]?.description.trim());
    return { lang, empty, outdated: !isReference(lang) && !!t?.based_on && t.based_on !== now };
  }).filter((p) => p.empty || p.outdated);
}

/** Applies a change to French or English: languages of unknown origin are first pinned to the texts as they were. */
export function editTexts(c: ConsentContent, lang: string, patch: Partial<BannerText>): ConsentContent {
  const current = c.texts[lang] ?? emptyText();
  if (!isReference(lang)) return { ...c, texts: { ...c.texts, [lang]: { ...current, ...patch, based_on: contentFingerprint(c) } } };
  const before = contentFingerprint(c);
  const texts = Object.fromEntries(Object.entries(c.texts).map(([l, t]) => [l, isReference(l) || t.based_on ? t : { ...t, based_on: before }]));
  return { ...c, texts: { ...texts, [lang]: { ...current, ...patch } } };
}

/** The ready-made text of a language (by its base code), limited to the offered categories; an empty one when there is none. */
export function addLanguage(c: ConsentContent, lang: string, templates: Record<string, BannerText>): ConsentContent {
  const ready = templates[lang.slice(0, 2)];
  const text = ready ? { ...ready, categories: Object.fromEntries(c.categories.flatMap((x) => (ready.categories[x.key] ? [[x.key, ready.categories[x.key]]] : []))) } : emptyText();
  // Ready-made texts follow the default French and English ones: changed ones make them "to check" straight away.
  const based_on = ready && !isReference(lang) ? fingerprint(templates['fr'], templates['en'], c.categories) : contentFingerprint(c);
  return { ...c, texts: { ...c.texts, [lang]: isReference(lang) ? text : { ...text, based_on } } };
}

export const removeLanguage = (c: ConsentContent, lang: string): ConsentContent =>
  isReference(lang) ? c : { ...c, texts: Object.fromEntries(Object.entries(c.texts).filter(([l]) => l !== lang)) };

/**
 * Adds or removes a category. A new one gets its ready-made text in every language that has one, and adding or removing a category
 * does not by itself make the other languages "to check".
 */
export function toggleCategory(c: ConsentContent, key: ConsentCategory, on: boolean, templates: Record<string, BannerText>): ConsentContent {
  const before = contentFingerprint(c), next = withCategory(c, key, on);
  if (next === c) return c;
  let texts = next.texts;
  if (on) texts = Object.fromEntries(Object.entries(texts).map(([l, t]) => {
    const ready = templates[l.slice(0, 2)]?.categories[key];
    return [l, ready && !t.categories[key] ? { ...t, categories: { ...t.categories, [key]: ready } } : t];
  }));
  const after = fingerprint(texts['fr'], texts['en'], next.categories);
  return { ...next, texts: Object.fromEntries(Object.entries(texts).map(([l, t]) => [l, t.based_on === before ? { ...t, based_on: after } : t])) };
}

/** The ready-made text of this language is still as offered: to be read before publishing. */
export function untouchedReady(c: ConsentContent, lang: string, templates: Record<string, BannerText>): boolean {
  const t = c.texts[lang], ready = isReference(lang) ? undefined : templates[lang.slice(0, 2)];
  return !!t && !!ready && TEXT_FIELDS.every((f) => t[f] === ready[f]);
}
