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
  'unsub.ask': ['Stop receiving the report of the dashboard "{dashboard}"?', 'Ne plus recevoir le rapport du tableau de bord «\u00a0{dashboard}\u00a0» ?'],
  'unsub.button': ['Unsubscribe', 'Se désabonner'],
  'unsub.done': ['You will no longer receive the report of "{dashboard}". Other reports are not affected.', 'Vous ne recevrez plus le rapport de «\u00a0{dashboard}\u00a0». Les autres rapports ne changent pas.'],
  'unsub.already': ['You were already unsubscribed from "{dashboard}".', 'Vous étiez déjà désabonné de «\u00a0{dashboard}\u00a0».'],
  'unsub.invalid': ['This link is not valid or the report no longer exists.', 'Ce lien n’est pas valide ou le rapport n’existe plus.'],
  // People outside the organization (#198): their report, the confirmation mail and the confirmation page.
  'footer.external': ['You receive this report because you agreed to get it from {org} on SheepTrack.', 'Vous recevez ce rapport parce que vous avez accepté de le recevoir de {org} sur SheepTrack.'],
  'unavailable.external': ['Unavailable: this widget could not be computed for this period.', 'Indisponible : ce widget n’a pas pu être calculé sur cette période.'],
  'omitted.external': ['Widgets that show or may show personal data are not included in this report.', 'Les widgets qui montrent ou peuvent montrer des données personnelles ne figurent pas dans ce rapport.'],
  'invite.subject': ['Confirm that you want to receive a SheepTrack report', 'Confirmez que vous voulez recevoir un rapport SheepTrack'],
  'invite.weekly': ['weekly report', 'rapport hebdomadaire'],
  'invite.monthly': ['monthly report', 'rapport mensuel'],
  'invite.intro': ['{inviter} ({org}) would like to send you the {frequency} of the dashboard "{dashboard}" by e-mail.', '{inviter} ({org}) souhaite vous envoyer par e-mail le {frequency} du tableau de bord «\u00a0{dashboard}\u00a0».'],
  'invite.nothing': ['Nothing will be sent until you confirm. If you do not know this person or do not want these reports, ignore this e-mail.', 'Rien ne vous sera envoyé tant que vous n’aurez pas confirmé. Si vous ne connaissez pas cette personne ou ne voulez pas de ces rapports, ignorez cet e-mail.'],
  'invite.link': ['Confirm: {url}', 'Confirmer : {url}'],
  'invite.expires': ['This link works until {date}.', 'Ce lien fonctionne jusqu’au {date}.'],
  'invite.personal': ['The report leaves out anything that shows or may show personal data. Each report has a link to unsubscribe.', 'Le rapport laisse de côté tout ce qui montre ou peut montrer des données personnelles. Chaque rapport contient un lien pour se désabonner.'],
  'confirm.title': ['Receive this report?', 'Recevoir ce rapport ?'],
  'confirm.ask': ['{inviter} ({org}) would like to send you the {frequency} of the dashboard "{dashboard}" by e-mail. Confirm only if you expected it.', '{inviter} ({org}) souhaite vous envoyer par e-mail le {frequency} du tableau de bord «\u00a0{dashboard}\u00a0». Ne confirmez que si vous l’attendiez.'],
  'confirm.button': ['Yes, send me this report', 'Oui, envoyez-moi ce rapport'],
  'confirm.doneTitle': ['You are subscribed', 'Abonnement confirmé'],
  'confirm.done': ['Done. You will receive the {frequency} of "{dashboard}". Each report has a link to unsubscribe.', 'C’est fait. Vous recevrez le {frequency} de «\u00a0{dashboard}\u00a0». Chaque rapport contient un lien pour vous désabonner.'],
  'confirm.already': ['Your address is already confirmed for this report.', 'Votre adresse est déjà confirmée pour ce rapport.'],
  'confirm.expired': ['This link has expired. Ask the person who invited you to send a new one.', 'Ce lien a expiré. Demandez à la personne qui vous a invité d’en envoyer un nouveau.'],
  'confirm.invalid': ['This link is not valid or the report no longer exists.', 'Ce lien n’est pas valide ou le rapport n’existe plus.'],
} as const satisfies Record<string, readonly [string, string]>;

export type TextKey = keyof typeof TEXTS;
const dictionary = (i: 0 | 1) => Object.fromEntries(Object.entries(TEXTS).map(([k, v]) => [k, v[i]])) as Record<TextKey, string>;
const DICT: Record<Lang, Record<TextKey, string>> = { en: dictionary(0), fr: dictionary(1) };

export type Translate = (key: TextKey, params?: Record<string, string | number>) => string;
export const translator = (lang: Lang): Translate => (key, params) => {
  const s = DICT[lang][key] ?? DICT.en[key];
  return params ? s.replace(/\{(\w+)\}/g, (_, k: string) => String(params[k] ?? `{${k}}`)) : s;
};
