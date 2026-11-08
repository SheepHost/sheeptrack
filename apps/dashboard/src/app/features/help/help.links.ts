import { GuideSlug } from './guide.model';

/** View -> guide. The only place that ties a screen to a guide; the type guarantees the slug exists. Longest prefix wins (`settings/install` before `settings`). */
export const VIEW_GUIDE = {
  overview: 'prise-en-main',
  sessions: 'replays',
  events: 'tendances-et-evenements',
  funnels: 'entonnoirs',
  retention: 'retention',
  paths: 'parcours',
  cohorts: 'cohortes',
  heatmaps: 'heatmaps',
  flags: 'feature-flags',
  experiments: 'experiences',
  consent: 'consentement',
  errors: 'erreurs-et-sourcemaps',
  dashboards: 'tableaux-de-bord',
  projects: 'projets-et-cles',
  organization: 'equipe-et-roles',
  settings: 'projets-et-cles',
  'settings/install': 'installer-sdk-web',
  'settings/keys': 'projets-et-cles',
  'settings/mcp': 'connecter-un-assistant-ia',
  'settings/team': 'equipe-et-roles',
  'settings/account': 'securite-compte',
  'settings/retention': 'rgpd-et-retention',
} as const satisfies Record<string, GuideSlug>;

export type HelpView = keyof typeof VIEW_GUIDE;

/** Guide for the screen at `url` (query and fragment ignored), or null when none applies. */
export function guideForUrl(url: string): GuideSlug | null {
  const path = url.split(/[?#]/)[0].replace(/^\/+|\/+$/g, '');
  const keys = Object.keys(VIEW_GUIDE) as HelpView[];
  const key = keys.filter((k) => path === k || path.startsWith(k + '/')).sort((a, b) => b.length - a.length)[0];
  return key ? VIEW_GUIDE[key] : null;
}
