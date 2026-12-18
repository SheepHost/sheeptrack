// Texts of the report e-mail, in the two languages of the product. Each recipient gets their own (users.language, English when unknown).

export type Lang = 'fr' | 'en';
export const isLang = (v: unknown): v is Lang => v === 'fr' || v === 'en';
/** The language of a recipient's mail, from `users.language`: English when none is saved or the value is unknown. */
export const mailLang = (saved: unknown): Lang => (isLang(saved) ? saved : 'en');

const en = {
  'subject': '{dashboard}: report for {period}',
  'subject.test': '[Test] {dashboard}: report for {period}',
  'eyebrow': 'SheepTrack · {project}',
  'period': 'Period: {period}',
  'weekly': 'Weekly report',
  'monthly': 'Monthly report',
  'compare': 'Change compared with the previous period.',
  'test': 'This is a test e-mail. It was sent to you only and did not change any schedule.',
  'unavailable': 'Unavailable: this widget could not be computed. Open the dashboard to see it.',
  'empty': 'No data for this period.',
  'empty.dashboard': 'This dashboard has no widgets yet.',
  'cta': 'Open the dashboard',
  'footer': 'You receive this report because you are a member of {org} on SheepTrack.',
  'unsubscribe': 'Unsubscribe from this report',
  'new': 'new',
  'pts': 'pts',
  'more': '{n} more rows are in the dashboard.',
  'bounce': 'Bounce rate', 'pageviews': 'Pageviews', 'visitors': 'Visitors', 'sessions': 'Sessions', 'avgSession': 'Average session',
  'topPages': 'Top pages', 'topSources': 'Top sources', 'topPaths': 'Most common paths',
  'conversion': 'Conversion', 'conversions': 'Conversions',
  'retention': 'Average retention',
  'retention.day': 'Day {n}', 'retention.week': 'Week {n}',
  'lc.new': 'New', 'lc.returning': 'Returning', 'lc.resurrecting': 'Resurrecting', 'lc.dormant': 'Dormant',
  'users': 'Users', 'stickiness.one': 'Active {n} day', 'stickiness.other': 'Active {n} days', 'stickiness.week.one': 'Active {n} week', 'stickiness.week.other': 'Active {n} weeks',
  'corr.success': 'Linked to conversion', 'corr.failure': 'Linked to drop-off', 'corr.odds': 'odds ratio {x}',
  'attribution': 'Last touch',
  'unsub.title': 'Unsubscribe from this report',
  'unsub.ask': 'Stop receiving the report of the dashboard "{dashboard}"?',
  'unsub.button': 'Unsubscribe',
  'unsub.done': 'You will no longer receive the report of "{dashboard}". Other reports are not affected.',
  'unsub.already': 'You were already unsubscribed from "{dashboard}".',
  'unsub.invalid': 'This link is not valid or the report no longer exists.',
} as const;

const fr: Record<keyof typeof en, string> = {
  'subject': '{dashboard} : rapport {period}',
  'subject.test': '[Test] {dashboard} : rapport {period}',
  'eyebrow': 'SheepTrack · {project}',
  'period': 'Période : {period}',
  'weekly': 'Rapport hebdomadaire',
  'monthly': 'Rapport mensuel',
  'compare': 'Évolution par rapport à la période précédente.',
  'test': 'Ceci est un e-mail de test. Il vous a été envoyé à vous seul et ne modifie aucune planification.',
  'unavailable': 'Indisponible : ce widget n’a pas pu être calculé. Ouvrez le dashboard pour le voir.',
  'empty': 'Aucune donnée sur cette période.',
  'empty.dashboard': 'Ce dashboard ne contient pas encore de widget.',
  'cta': 'Ouvrir le dashboard',
  'footer': 'Vous recevez ce rapport parce que vous êtes membre de {org} sur SheepTrack.',
  'unsubscribe': 'Se désabonner de ce rapport',
  'new': 'nouveau',
  'pts': 'pts',
  'more': '{n} lignes de plus sont dans le dashboard.',
  'bounce': 'Taux de rebond', 'pageviews': 'Pages vues', 'visitors': 'Visiteurs', 'sessions': 'Sessions', 'avgSession': 'Durée moyenne de session',
  'topPages': 'Pages les plus vues', 'topSources': 'Principales sources', 'topPaths': 'Parcours les plus fréquents',
  'conversion': 'Conversion', 'conversions': 'Conversions',
  'retention': 'Rétention moyenne',
  'retention.day': 'Jour {n}', 'retention.week': 'Semaine {n}',
  'lc.new': 'Nouveaux', 'lc.returning': 'Récurrents', 'lc.resurrecting': 'Réactivés', 'lc.dormant': 'Dormants',
  'users': 'Utilisateurs', 'stickiness.one': 'Actifs {n} jour', 'stickiness.other': 'Actifs {n} jours', 'stickiness.week.one': 'Actifs {n} semaine', 'stickiness.week.other': 'Actifs {n} semaines',
  'corr.success': 'Lié à la conversion', 'corr.failure': 'Lié à l’abandon', 'corr.odds': 'rapport de cotes {x}',
  'attribution': 'Dernier contact',
  'unsub.title': 'Se désabonner de ce rapport',
  'unsub.ask': 'Ne plus recevoir le rapport du dashboard « {dashboard} » ?',
  'unsub.button': 'Se désabonner',
  'unsub.done': 'Vous ne recevrez plus le rapport de « {dashboard} ». Les autres rapports ne changent pas.',
  'unsub.already': 'Vous étiez déjà désabonné de « {dashboard} ».',
  'unsub.invalid': 'Ce lien n’est pas valide ou le rapport n’existe plus.',
};

export type TextKey = keyof typeof en;
const DICT: Record<Lang, Record<TextKey, string>> = { en, fr };

export type Translate = (key: TextKey, params?: Record<string, string | number>) => string;
export const translator = (lang: Lang): Translate => (key, params) => {
  const s = DICT[lang][key] ?? DICT.en[key];
  return params ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`)) : s;
};
