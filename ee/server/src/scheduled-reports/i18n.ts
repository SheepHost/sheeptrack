// Texts of the report e-mail, in the two languages of the product. Each recipient gets their own (users.language, English when unknown).

export type Lang = 'fr' | 'en';
export const isLang = (v: unknown): v is Lang => v === 'fr' || v === 'en';
/** The language of a recipient's mail, from `users.language`: English when none is saved or the value is unknown. */
export const mailLang = (saved: unknown): Lang => (isLang(saved) ? saved : 'en');

/** Every text once, as [English, French]: a key cannot be added in one language and forgotten in the other. */
const TEXTS = {
  'subject': ['{dashboard}: report for {period}', '{dashboard} : rapport {period}'],
  'subject.test': ['[Test] {dashboard}: report for {period}', '[Test] {dashboard} : rapport {period}'],
  'eyebrow': ['SheepTrack · {project}', 'SheepTrack · {project}'],
  'period': ['Period: {period}', 'Période : {period}'],
  'weekly': ['Weekly report', 'Rapport hebdomadaire'],
  'monthly': ['Monthly report', 'Rapport mensuel'],
  'compare': ['Change compared with the previous period.', 'Évolution par rapport à la période précédente.'],
  'test': ['This is a test e-mail. It was sent to you only and did not change any schedule.', 'Ceci est un e-mail de test. Il vous a été envoyé à vous seul et ne modifie aucune planification.'],
  'unavailable': ['Unavailable: this widget could not be computed. Open the dashboard to see it.', 'Indisponible : ce widget n’a pas pu être calculé. Ouvrez le tableau de bord pour le voir.'],
  'denied': ['Not available for your role: this widget shows personal data.', 'Non disponible pour votre rôle : ce widget montre des données personnelles.'],
  'empty': ['No data for this period.', 'Aucune donnée sur cette période.'],
  'empty.dashboard': ['This dashboard has no widgets yet.', 'Ce tableau de bord ne contient pas encore de widget.'],
  'line': ['{label}: {value}', '{label} : {value}'],
  'cta': ['Open the dashboard', 'Ouvrir le tableau de bord'],
  'footer': ['You receive this report because you are a member of {org} on SheepTrack.', 'Vous recevez ce rapport parce que vous êtes membre de {org} sur SheepTrack.'],
  'unsubscribe': ['Unsubscribe from this report', 'Se désabonner de ce rapport'],
  'new': ['new', 'nouveau'],
  'pts': ['pts', 'pts'],
  'more': ['{n} more rows are in the dashboard.', '{n} lignes de plus sont dans le tableau de bord.'],
  'bounce': ['Bounce rate', 'Taux de rebond'],
  'pageviews': ['Pageviews', 'Pages vues'],
  'visitors': ['Visitors', 'Visiteurs'],
  'sessions': ['Sessions', 'Sessions'],
  'avgSession': ['Average session', 'Durée moyenne de session'],
  'topPages': ['Top pages', 'Pages les plus vues'],
  'topSources': ['Top sources', 'Principales sources'],
  'topPaths': ['Most common paths', 'Parcours les plus fréquents'],
  'pageview': ['Page view', 'Page vue'],
  'none': ['(none)', '(aucune)'],
  'conversion': ['Conversion', 'Conversion'],
  'converted': ['{n} of {total}', '{n} sur {total}'],
  'conversions': ['Conversions', 'Conversions'],
  'retention': ['Average retention', 'Rétention moyenne'],
  'retention.day': ['Day {n}', 'Jour {n}'],
  'retention.week': ['Week {n}', 'Semaine {n}'],
  'lc.new': ['New', 'Nouveaux'],
  'lc.returning': ['Returning', 'Récurrents'],
  'lc.resurrecting': ['Resurrecting', 'Réactivés'],
  'lc.dormant': ['Dormant', 'Dormants'],
  'lc.sum.day': ['sum of the days: a person counts once a day', 'cumul des jours : une personne compte une fois par jour'],
  'lc.sum.week': ['sum of the weeks: a person counts once a week', 'cumul des semaines : une personne compte une fois par semaine'],
  'users': ['Users', 'Utilisateurs'],
  'stickiness.one': ['Active {n} day', 'Actifs {n} jour'],
  'stickiness.other': ['Active {n} days', 'Actifs {n} jours'],
  'stickiness.week.one': ['Active {n} week', 'Actifs {n} semaine'],
  'stickiness.week.other': ['Active {n} weeks', 'Actifs {n} semaines'],
  'corr.success': ['Linked to conversion', 'Lié à la conversion'],
  'corr.failure': ['Linked to drop-off', 'Lié à l’abandon'],
  'corr.odds': ['odds ratio', 'rapport de cotes'],
  'attribution': ['Last touch', 'Dernier contact'],
  'unsub.title': ['Unsubscribe from this report', 'Se désabonner de ce rapport'],
  'unsub.ask': ['Stop receiving the report of the dashboard "{dashboard}"?', 'Ne plus recevoir le rapport du tableau de bord « {dashboard} » ?'],
  'unsub.button': ['Unsubscribe', 'Se désabonner'],
  'unsub.done': ['You will no longer receive the report of "{dashboard}". Other reports are not affected.', 'Vous ne recevrez plus le rapport de « {dashboard} ». Les autres rapports ne changent pas.'],
  'unsub.already': ['You were already unsubscribed from "{dashboard}".', 'Vous étiez déjà désabonné de « {dashboard} ».'],
  'unsub.invalid': ['This link is not valid or the report no longer exists.', 'Ce lien n’est pas valide ou le rapport n’existe plus.'],
} as const satisfies Record<string, readonly [string, string]>;

export type TextKey = keyof typeof TEXTS;
const dictionary = (i: 0 | 1) => Object.fromEntries(Object.entries(TEXTS).map(([k, v]) => [k, v[i]])) as Record<TextKey, string>;
const DICT: Record<Lang, Record<TextKey, string>> = { en: dictionary(0), fr: dictionary(1) };

export type Translate = (key: TextKey, params?: Record<string, string | number>) => string;
export const translator = (lang: Lang): Translate => (key, params) => {
  const s = DICT[lang][key] ?? DICT.en[key];
  return params ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`)) : s;
};
