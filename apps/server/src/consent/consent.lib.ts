// Consent banner configuration: CNIL-aligned defaults (FR-CMP-03/06/09) and validation (unit-tested in consent.lib.test.ts).
import { BadRequestException } from '@nestjs/common';
import { CONSENT_CATEGORIES, type ConsentCategory } from '@sheeptrack/protocol';
import { isObject as isObj } from '../ingest/ingest.lib.js';
import { OTHER_NOTES, OTHER_TEXTS } from './consent.languages.js';

export const CATEGORY_KEYS = CONSENT_CATEGORIES;
/** 13 months: the longest lifetime the CNIL accepts for an audience-measurement tracker (FR-CMP-04). */
export const MAX_VALIDITY_DAYS = 395;
export const MAX_LANGUAGES = 20;

export interface BannerText {
  title: string; body: string; accept_all: string; reject_all: string; customize: string; save: string; manage: string;
  /** Label of the banner's own "refuse the exempt measurement too" control (optional: a default is served when exempt measurement is on). */
  refuse_measurement?: string;
  /** Set by the editor on languages other than French and English: fingerprint of the French and English texts it was written from. */
  based_on?: string;
  categories: Partial<Record<ConsentCategory, { label: string; description: string }>>;
}
export interface ConsentSettings {
  enabled: boolean; exempt_analytics: boolean; respect_gpc: boolean; validity_days: number; regions: 'eu' | 'always';
  style: { primary?: string; background?: string; text?: string; font?: string; position?: 'bottom' | 'bottom-left' | 'center'; logo_url?: string };
}
export interface ConsentContent {
  categories: { key: ConsentCategory; required: boolean }[];
  texts: Record<string, BannerText>;
  settings: ConsentSettings;
}

export const DEFAULT_CATEGORIES: ConsentContent['categories'] = [
  { key: 'necessary', required: true }, { key: 'analytics', required: false }, { key: 'replay', required: false },
  { key: 'personalization', required: false }, { key: 'marketing', required: false },
];

/**
 * Longest event retention for a project with exempt measurement on (CNIL audience measurement criteria: data kept 25 months at most).
 * A longer one already saved is kept (never shortened behind the owner's back): the dashboard warns, and only a change above it is refused.
 */
export const EXEMPT_MAX_EVENTS_DAYS = 760;

/** Whether the latest published consent config turns exempt measurement on (banner shown or switched off). */
export const exemptOn = (row: { settings: unknown } | null | undefined) => isObj(row?.settings) && row.settings.exempt_analytics === true;

/** Replaced by the validity of the choice, in days, when the banner is served (texts written before it keep their own wording). */
export const DAYS_TOKEN = '{days}';

// "Tout refuser" sits at the same level as "Tout accepter"; silence and scrolling count as refusal; the choice can be
// changed at any time (CNIL guidance, FR-CMP-03/06/07). Replay is named in plain words on the first level (CNIL, rejeu de session, 2026).
export const DEFAULT_TEXTS: Record<string, BannerText> = {
  fr: {
    title: 'Votre vie privée, votre choix',
    body: 'Avec votre accord, nous mesurons l’audience de ce site, nous enregistrons votre navigation pour la rejouer et corriger les problèmes, et nous personnalisons votre expérience. '
      + 'Vous pouvez accepter ou refuser chaque catégorie. Sans choix de votre part, aucun traceur facultatif n’est déposé. '
      + `Votre choix est conservé ${DAYS_TOKEN} jours et vous pouvez le modifier ou le retirer à tout moment via « Gérer mes cookies ».`,
    accept_all: 'Tout accepter', reject_all: 'Tout refuser', customize: 'Personnaliser', save: 'Enregistrer mes choix', manage: 'Gérer mes cookies',
    refuse_measurement: 'Refuser aussi la mesure d’audience',
    categories: {
      necessary: { label: 'Strictement nécessaires', description: 'Indispensables au fonctionnement du site. Ils ne peuvent pas être désactivés.' },
      analytics: { label: 'Mesure d’audience', description: 'Nous aident à comprendre comment le site est utilisé (pages vues, parcours).' },
      replay: { label: 'Relecture de sessions', description: 'Enregistre vos actions et les pages affichées pour les rejouer, identifier les difficultés rencontrées et améliorer le site. Les champs de saisie sont masqués.' },
      personalization: { label: 'Personnalisation', description: 'Vous reconnaît d’une visite à l’autre pour adapter les fonctionnalités qui vous sont proposées.' },
      marketing: { label: 'Marketing', description: 'Permet de mesurer l’efficacité de nos campagnes et de vous proposer des contenus adaptés.' },
    },
  },
  en: {
    title: 'Your privacy, your choice',
    body: 'With your consent, we measure the audience of this site, record your browsing so we can replay it and fix problems, and personalise your experience. '
      + 'You can accept or refuse each category. If you make no choice, no optional tracker is set. '
      + `Your choice is kept for ${DAYS_TOKEN} days and you can change or withdraw it at any time with “Manage my cookies”.`,
    accept_all: 'Accept all', reject_all: 'Reject all', customize: 'Customise', save: 'Save my choices', manage: 'Manage my cookies',
    refuse_measurement: 'Also refuse audience measurement',
    categories: {
      necessary: { label: 'Strictly necessary', description: 'Required for the site to work. They cannot be switched off.' },
      analytics: { label: 'Audience measurement', description: 'Help us understand how the site is used (page views, journeys).' },
      replay: { label: 'Session replay', description: 'Records your actions and the pages displayed to replay them, identify the difficulties you meet and improve the site. Form fields are masked.' },
      personalization: { label: 'Personalisation', description: 'Recognises you between visits to adapt the features offered to you.' },
      marketing: { label: 'Marketing', description: 'Measures the effectiveness of our campaigns and offers you relevant content.' },
    },
  },
};

/**
 * Added to the message of the banner when the project turns on exempt measurement: it goes on after "Reject all", and the banner
 * must say so. Not stored: a banner saved before the option was turned on becomes truthful too. Languages without their own get the English one.
 */
export const EXEMPT_NOTE: Record<string, string> = {
  ...OTHER_NOTES,
  fr: 'Une mesure d’audience limitée fonctionne sans votre accord et continue si vous refusez : pages vues, clics et défilement, sans rien écrire dans votre navigateur et sans enregistrer votre navigation. Vous pouvez la refuser aussi.',
  en: 'A limited audience measurement runs without your consent and continues if you refuse: pages viewed, clicks and scrolling, without writing anything in your browser or recording your browsing. You can refuse it too.',
};

/**
 * The texts as the SDK shows them: {days} replaced by the validity, and with exempt measurement on, the note above and a label for
 * the banner's own refusal control. Stored texts that are not the expected shape are passed through as they are.
 */
/** Sentences of the default replay description that stop being true when the project records form fields as typed. */
const MASK_SENTENCES = [
  ' Les champs de saisie sont masqués.', ' Form fields are masked.', ' Eingabefelder werden maskiert.', ' Los campos de formulario se ocultan.',
  ' I campi dei moduli sono mascherati.', ' Formuliervelden worden afgeschermd.', ' Os campos de formulário são ocultados.', ' Pola formularzy są maskowane.',
];

/** Every ready-made text: the French and English defaults, then the languages the editor can add. */
export const readyTexts = (): Record<string, BannerText> => structuredClone({ ...DEFAULT_TEXTS, ...OTHER_TEXTS });

export function servedTexts(texts: unknown, s: { exempt_analytics?: boolean; validity_days?: number }, maskInputs = true): Record<string, unknown> {
  if (!isObj(texts)) return {};
  const out: Record<string, unknown> = {};
  for (const [lang, raw] of Object.entries(texts)) {
    if (!isObj(raw)) { out[lang] = raw; continue; }
    const t: Record<string, unknown> = { ...raw }, base = lang.slice(0, 2);
    delete t.based_on; // editor bookkeeping, of no use to a visitor
    if (typeof t.body === 'string') {
      const body = t.body.replaceAll(DAYS_TOKEN, String(s.validity_days ?? DEFAULT_SETTINGS.validity_days)), note = EXEMPT_NOTE[base] ?? EXEMPT_NOTE.en;
      t.body = s.exempt_analytics && !body.includes(note) ? `${body} ${note}` : body;
    }
    const replay = isObj(t.categories) && isObj(t.categories.replay) ? t.categories.replay : null;
    if (!maskInputs && replay && typeof replay.description === 'string') {
      const description = MASK_SENTENCES.reduce((d, m) => d.replace(m, ''), replay.description);
      t.categories = { ...(t.categories as object), replay: { ...replay, description } };
    }
    if (s.exempt_analytics && !(typeof t.refuse_measurement === 'string' && t.refuse_measurement.trim())) t.refuse_measurement = (DEFAULT_TEXTS[base] ?? OTHER_TEXTS[base] ?? DEFAULT_TEXTS.en).refuse_measurement;
    out[lang] = t;
  }
  return out;
}

/** Shown everywhere: a visitor who sees no banner cannot accept, so would never have a replay. Projects keep the regions they published. */
export const DEFAULT_SETTINGS: ConsentSettings = { enabled: true, exempt_analytics: false, respect_gpc: true, validity_days: 180, regions: 'always', style: {} };

export const defaultContent = (): ConsentContent => structuredClone({ categories: DEFAULT_CATEGORIES, texts: DEFAULT_TEXTS, settings: DEFAULT_SETTINGS });

const bad = (m: string) => new BadRequestException(m);
const str = (v: unknown, max: number, where: string): string => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw bad(`${where} must be a non-empty string of at most ${max} characters`);
  return v;
};
const TEXT_FIELDS = ['title', 'body', 'accept_all', 'reject_all', 'customize', 'save', 'manage'] as const;
const COLOR = /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|rgba?\([\d\s.,%]+\))$/i; // injected in CSS by the SDK: no url(), ;, } …
/** CSS named colours (CSS Color 4): any other word would be ignored by the browser. */
const COLOR_NAMES = new Set((
  'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse ' +
  'chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta ' +
  'darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
  'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green ' +
  'greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan ' +
  'lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey ' +
  'lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen ' +
  'mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive ' +
  'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple ' +
  'rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey ' +
  'snow springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat white whitesmoke yellow yellowgreen'
).split(' '));
const isColor = (c: string) => COLOR.test(c) || COLOR_NAMES.has(c.toLowerCase());
const FONT = /^[\w ,'"-]{1,100}$/;

/**
 * Applies a partial `settings` update onto the current ones, field by field (shallow): a field that is not sent keeps its current
 * value, so editing `enabled` cannot reset `validity_days`, `regions`, `style`… to their defaults. A sent `style` replaces the
 * whole style object. A non-object patch (the DTO refuses those before) is returned as is.
 *
 * Behaviour change: a `null` field (or a `null` patch) used to mean "reset to the default"; it now counts as "not sent" and keeps the
 * current value. There is no way to reset one setting to its default through this update: send the default value itself.
 */
export function mergeSettings(current: unknown, patch: unknown): unknown {
  if (patch === undefined || patch === null) return current;
  if (!isObj(patch)) return patch;
  return { ...(isObj(current) ? current : {}), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== null)) };
}

/**
 * Validates a full banner configuration and returns the sanitized copy (unknown keys dropped). Throws 400.
 * `stored`: the style already saved. A colour or logo that is unchanged stays accepted, so a banner saved under looser rules can
 * still be edited, switched off and published.
 */
export function normalizeContent(input: { categories?: unknown; texts?: unknown; settings?: unknown }, stored: ConsentSettings['style'] = {}): ConsentContent {
  const { categories, texts, settings } = input;
  if (!Array.isArray(categories) || categories.length > CATEGORY_KEYS.length) throw bad('categories must be an array of { key, required }');
  const cats = categories.map((c, i) => {
    if (!isObj(c) || !CATEGORY_KEYS.includes(c.key as ConsentCategory) || typeof c.required !== 'boolean') throw bad(`categories[${i}] must be { key: ${CATEGORY_KEYS.join('|')}, required: boolean }`);
    return { key: c.key as ConsentCategory, required: c.key === 'necessary' ? true : c.required };
  });
  if (new Set(cats.map((c) => c.key)).size !== cats.length) throw bad('categories must be unique');
  if (!cats.some((c) => c.key === 'necessary')) throw bad('the "necessary" category is mandatory');

  if (!isObj(texts)) throw bad('texts must be an object keyed by language');
  for (const lang of ['fr', 'en']) if (!isObj(texts[lang])) throw bad(`texts.${lang} is required (French and English at minimum)`);
  const outTexts: Record<string, BannerText> = {};
  for (const [lang, raw] of Object.entries(texts)) {
    if (Object.keys(texts).length > MAX_LANGUAGES) throw bad(`texts: at most ${MAX_LANGUAGES} languages`);
    if (!/^[a-z]{2}(-[A-Za-z]{2})?$/.test(lang)) throw bad(`texts: invalid language "${lang}"`);
    if (!isObj(raw)) throw bad(`texts.${lang} must be an object`);
    const t = {} as BannerText;
    for (const f of TEXT_FIELDS) t[f] = str(raw[f], f === 'body' ? 3000 : 200, `texts.${lang}.${f}`);
    if (raw.refuse_measurement !== undefined && raw.refuse_measurement !== '') t.refuse_measurement = str(raw.refuse_measurement, 200, `texts.${lang}.refuse_measurement`);
    if (typeof raw.based_on === 'string' && /^[a-z0-9]{1,32}$/.test(raw.based_on)) t.based_on = raw.based_on;
    t.categories = {};
    const rc = isObj(raw.categories) ? raw.categories : {};
    for (const c of cats) {
      const x = rc[c.key];
      if (x === undefined) continue;
      if (!isObj(x)) throw bad(`texts.${lang}.categories.${c.key} must be { label, description }`);
      t.categories[c.key] = { label: str(x.label, 200, `texts.${lang}.categories.${c.key}.label`), description: str(x.description, 1000, `texts.${lang}.categories.${c.key}.description`) };
    }
    outTexts[lang] = t;
  }

  const s = isObj(settings) ? settings : {};
  const flag = (k: 'enabled' | 'exempt_analytics' | 'respect_gpc'): boolean => {
    if (s[k] !== undefined && typeof s[k] !== 'boolean') throw bad(`settings.${k} must be a boolean`);
    return (s[k] as boolean | undefined) ?? DEFAULT_SETTINGS[k];
  };
  const days = s.validity_days ?? DEFAULT_SETTINGS.validity_days;
  if (!Number.isInteger(days) || (days as number) < 1 || (days as number) > MAX_VALIDITY_DAYS) throw bad(`settings.validity_days must be an integer between 1 and ${MAX_VALIDITY_DAYS}`);
  const regions = s.regions ?? DEFAULT_SETTINGS.regions;
  if (regions !== 'eu' && regions !== 'always') throw bad('settings.regions must be "eu" or "always"');
  const st = isObj(s.style) ? s.style : {};
  const style: ConsentSettings['style'] = {};
  for (const k of ['primary', 'background', 'text'] as const) if (st[k] !== undefined) style[k] = (isColor(String(st[k])) || st[k] === stored[k] ? String(st[k]) : (() => { throw bad(`settings.style.${k} must be a CSS color (#rgb, #rrggbb, rgb() or a colour name)`); })());
  if (st.font !== undefined) style.font = FONT.test(String(st.font)) ? String(st.font) : (() => { throw bad('settings.style.font contains forbidden characters'); })();
  if (st.position !== undefined) {
    if (!['bottom', 'bottom-left', 'center'].includes(st.position as string)) throw bad('settings.style.position must be bottom, bottom-left or center');
    style.position = st.position as 'bottom';
  }
  if (st.logo_url !== undefined) {
    if (typeof st.logo_url !== 'string' || st.logo_url.length > 500 || (!/^https:\/\/[^\s"'<>()]+$/i.test(st.logo_url) && st.logo_url !== stored.logo_url)) throw bad('settings.style.logo_url must be an https URL');
    style.logo_url = st.logo_url;
  }
  return {
    categories: cats, texts: outTexts,
    settings: { enabled: flag('enabled'), exempt_analytics: flag('exempt_analytics'), respect_gpc: flag('respect_gpc'), validity_days: days as number, regions, style },
  };
}

/** CSV cell with spreadsheet-formula neutralisation (=, +, -, @ at the start). */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}
