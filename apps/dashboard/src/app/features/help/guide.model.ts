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
  'tendances-et-evenements', 'entonnoirs', 'retention', 'parcours', 'cohortes', 'tableaux-de-bord', 'heatmaps',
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
