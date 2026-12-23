import { Guide, GuideSlug, HelpLang } from '../guide.model';

type Loader = () => Promise<{ default: Guide }>;

/** One lazy chunk per guide and language: the content never enters the initial bundle. */
export const CONTENT: Record<HelpLang, Record<GuideSlug, Loader>> = {
  fr: {
    'prise-en-main': () => import('./fr/prise-en-main'),
    'concepts': () => import('./fr/concepts'),
    'installer-sdk-web': () => import('./fr/installer-sdk-web'),
    'installer-avec-un-agent': () => import('./fr/installer-avec-un-agent'),
    'connecter-un-assistant-ia': () => import('./fr/connecter-un-assistant-ia'),
    'utiliser-l-api': () => import('./fr/utiliser-l-api'),
    'installer-android': () => import('./fr/installer-android'),
    'identifier-utilisateurs': () => import('./fr/identifier-utilisateurs'),
    'evenements-personnalises': () => import('./fr/evenements-personnalises'),
    'tendances-et-evenements': () => import('./fr/tendances-et-evenements'),
    'entonnoirs': () => import('./fr/entonnoirs'),
    'retention': () => import('./fr/retention'),
    'parcours': () => import('./fr/parcours'),
    'revenu': () => import('./fr/revenu'),
    'cohortes': () => import('./fr/cohortes'),
    'tableaux-de-bord': () => import('./fr/tableaux-de-bord'),
    'heatmaps': () => import('./fr/heatmaps'),
    'replays': () => import('./fr/replays'),
    'erreurs-et-sourcemaps': () => import('./fr/erreurs-et-sourcemaps'),
    'feature-flags': () => import('./fr/feature-flags'),
    'experiences': () => import('./fr/experiences'),
    'consentement': () => import('./fr/consentement'),
    'rgpd-et-retention': () => import('./fr/rgpd-et-retention'),
    'partage-securise': () => import('./fr/partage-securise'),
    'equipe-et-roles': () => import('./fr/equipe-et-roles'),
    'projets-et-cles': () => import('./fr/projets-et-cles'),
    'securite-compte': () => import('./fr/securite-compte'),
    'sso-organisation': () => import('./fr/sso-organisation'),
    'usage-et-plan': () => import('./fr/usage-et-plan'),
    'auto-hebergement': () => import('./fr/auto-hebergement'),
  },
  en: {
    'prise-en-main': () => import('./en/prise-en-main'),
    'concepts': () => import('./en/concepts'),
    'installer-sdk-web': () => import('./en/installer-sdk-web'),
    'installer-avec-un-agent': () => import('./en/installer-avec-un-agent'),
    'connecter-un-assistant-ia': () => import('./en/connecter-un-assistant-ia'),
    'utiliser-l-api': () => import('./en/utiliser-l-api'),
    'installer-android': () => import('./en/installer-android'),
    'identifier-utilisateurs': () => import('./en/identifier-utilisateurs'),
    'evenements-personnalises': () => import('./en/evenements-personnalises'),
    'tendances-et-evenements': () => import('./en/tendances-et-evenements'),
    'entonnoirs': () => import('./en/entonnoirs'),
    'retention': () => import('./en/retention'),
    'parcours': () => import('./en/parcours'),
    'revenu': () => import('./en/revenu'),
    'cohortes': () => import('./en/cohortes'),
    'tableaux-de-bord': () => import('./en/tableaux-de-bord'),
    'heatmaps': () => import('./en/heatmaps'),
    'replays': () => import('./en/replays'),
    'erreurs-et-sourcemaps': () => import('./en/erreurs-et-sourcemaps'),
    'feature-flags': () => import('./en/feature-flags'),
    'experiences': () => import('./en/experiences'),
    'consentement': () => import('./en/consentement'),
    'rgpd-et-retention': () => import('./en/rgpd-et-retention'),
    'partage-securise': () => import('./en/partage-securise'),
    'equipe-et-roles': () => import('./en/equipe-et-roles'),
    'projets-et-cles': () => import('./en/projets-et-cles'),
    'securite-compte': () => import('./en/securite-compte'),
    'sso-organisation': () => import('./en/sso-organisation'),
    'usage-et-plan': () => import('./en/usage-et-plan'),
    'auto-hebergement': () => import('./en/auto-hebergement'),
  },
};

export interface LoadedGuide { guide: Guide; /** Language actually served (en when the requested translation is missing). */ lang: HelpLang }

/** Guide in `lang`, falling back to English (then French as a last resort) when that translation is missing or fails to load. */
export async function loadGuide(slug: GuideSlug, lang: HelpLang): Promise<LoadedGuide> {
  const order: HelpLang[] = lang === 'en' ? ['en', 'fr'] : [lang, 'en'];
  let last: unknown;
  for (const l of order) {
    try { return { guide: (await CONTENT[l][slug]()).default, lang: l }; } catch (e) { last = e; }
  }
  throw last;
}
