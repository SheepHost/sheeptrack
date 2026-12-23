export type GuideCategory = 'start' | 'install' | 'analytics' | 'replay' | 'flags' | 'privacy' | 'admin';

export interface GuideSection {
  id: string;
  title: string;
  /** Minimal markdown: paragraphs, `- ` lists, **bold**, `code`, fenced ``` blocks, [text](/route) links. No raw HTML. */
  body: string;
}

export interface Guide {
  slug: string;
  category: GuideCategory;
  title: string;
  /** One sentence, shown in lists and search results. */
  summary: string;
  sections: GuideSection[];
  /** Slugs of related guides. */
  related?: string[];
}

export type HelpLang = 'fr' | 'en';

/** Every guide is a module `content/<lang>/<slug>.ts` with `export default guide satisfies Guide`. */
export const GUIDE_SLUGS = [
  // start
  'prise-en-main', 'concepts',
  // install
  'installer-sdk-web', 'installer-avec-un-agent', 'connecter-un-assistant-ia', 'utiliser-l-api', 'installer-android', 'identifier-utilisateurs', 'evenements-personnalises',
  // analytics
  'tendances-et-evenements', 'entonnoirs', 'retention', 'parcours', 'revenu', 'cohortes', 'tableaux-de-bord', 'heatmaps',
  // replay
  'replays', 'erreurs-et-sourcemaps',
  // flags
  'feature-flags', 'experiences',
  // privacy
  'consentement', 'rgpd-et-retention', 'partage-securise',
  // admin
  'equipe-et-roles', 'projets-et-cles', 'securite-compte', 'sso-organisation', 'usage-et-plan', 'auto-hebergement',
] as const;
export type GuideSlug = (typeof GUIDE_SLUGS)[number];

/**
 * Category of every guide, language-independent, so a guide's siblings (previous / next) can be found without importing the content of the
 * others. Kept in step with the `category` field of each guide module by guide.model.spec.ts.
 */
export const GUIDE_CATEGORY: Record<GuideSlug, GuideCategory> = {
  'prise-en-main': 'start', 'concepts': 'start',
  'installer-sdk-web': 'install', 'installer-avec-un-agent': 'install', 'connecter-un-assistant-ia': 'install', 'utiliser-l-api': 'install',
  'installer-android': 'install', 'identifier-utilisateurs': 'install', 'evenements-personnalises': 'install',
  'tendances-et-evenements': 'analytics', 'entonnoirs': 'analytics', 'retention': 'analytics', 'parcours': 'analytics', 'revenu': 'analytics', 'cohortes': 'analytics',
  'tableaux-de-bord': 'analytics', 'heatmaps': 'analytics',
  'replays': 'replay', 'erreurs-et-sourcemaps': 'replay',
  'feature-flags': 'flags', 'experiences': 'flags',
  'consentement': 'privacy', 'rgpd-et-retention': 'privacy', 'partage-securise': 'privacy',
  'equipe-et-roles': 'admin', 'projets-et-cles': 'admin', 'securite-compte': 'admin', 'sso-organisation': 'admin', 'usage-et-plan': 'admin', 'auto-hebergement': 'admin',
};

/** Slugs of the guides in `category`, in reading order. */
export const slugsOf = (category: GuideCategory): GuideSlug[] => GUIDE_SLUGS.filter((s) => GUIDE_CATEGORY[s] === category);
