/**
 * Text of the billing e-mails the server sends on its own, in the recipient's language (`users.locale`, fr or en; anything else = en).
 * Plain text, like the other e-mails of the server.
 */
export type MailLocale = 'fr' | 'en';
export const mailLocale = (v: string | null | undefined): MailLocale => (v === 'fr' ? 'fr' : 'en');

export type QuotaMetric = 'events' | 'replay_sessions' | 'replay_bytes';
export const QUOTA_METRICS: readonly QuotaMetric[] = ['events', 'replay_sessions', 'replay_bytes'];

const GB = 1024 ** 3, MB = 1024 ** 2;

/** 812 345 / 812,345; bytes as GB (2 decimals) from 1 GB, MB below. */
export function formatAmount(locale: MailLocale, metric: QuotaMetric, n: number): string {
  const tag = locale === 'fr' ? 'fr-FR' : 'en-US';
  if (metric !== 'replay_bytes') return new Intl.NumberFormat(tag).format(n);
  if (n >= GB) return `${new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }).format(n / GB)} ${locale === 'fr' ? 'Go' : 'GB'}`;
  return `${new Intl.NumberFormat(tag, { maximumFractionDigits: 0 }).format(n / MB)} ${locale === 'fr' ? 'Mo' : 'MB'}`;
}

const NAMES: Record<MailLocale, Record<QuotaMetric, string>> = {
  en: { events: 'events', replay_sessions: 'session replays', replay_bytes: 'replay storage' },
  // French: with the preposition, for "quota d'événements"
  fr: { events: "d'événements", replay_sessions: 'de replays de session', replay_bytes: 'de stockage des replays' },
};

/** What stops at 100 %, as the subject of a sentence. */
const REFUSED: Record<MailLocale, Record<QuotaMetric, string>> = {
  en: { events: 'new events', replay_sessions: 'new session replays', replay_bytes: 'new replay recordings' },
  fr: { events: 'les nouveaux événements', replay_sessions: 'les nouveaux replays de session', replay_bytes: 'les nouveaux enregistrements de replay' },
};

/** First day of the month after `period` (YYYY-MM), written for people. */
function nextMonth(locale: MailLocale, period: string): string {
  const [y, m] = period.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 1)); // month m (1-based) is index m-1: index m is the next month
  if (locale === 'fr') return `1er ${new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d)}`;
  return new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(d);
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface QuotaMailInput {
  locale: MailLocale;
  org: string;
  metric: QuotaMetric;
  level: 80 | 100;
  used: number;
  limit: number;
  period: string;
  /** Organization > Plan */
  url: string;
  /** Extra usage paid with credit points is switched on and usable: at 100 % ingestion goes on. */
  creditsOn?: boolean;
  /** The organization could switch credits on (paid plan): the 100 % mail says so. */
  creditsAvailable?: boolean;
}

export function quotaMail(i: QuotaMailInput): { subject: string; text: string } {
  const name = NAMES[i.locale][i.metric];
  const used = formatAmount(i.locale, i.metric, i.used), limit = formatAmount(i.locale, i.metric, i.limit);
  const reset = nextMonth(i.locale, i.period);
  if (i.locale === 'fr') {
    const subject = i.level === 100 ? `${i.org} : quota ${name} atteint` : `${i.org} : 80 % du quota ${name} utilisé`;
    const lines = [
      'Bonjour,',
      '',
      i.level === 100
        ? `L'organisation ${i.org} a atteint son quota mensuel ${name} : ${used} sur ${limit} (mois ${i.period}).`
        : `L'organisation ${i.org} a utilisé 80 % de son quota mensuel ${name} : ${used} sur ${limit} (mois ${i.period}).`,
      '',
      i.level === 100
        ? (i.creditsOn
          ? 'Les crédits sont activés : la collecte continue et l\'usage au-delà du quota est décompté de votre solde de points.'
          : `${cap(REFUSED.fr[i.metric])} sont refusés jusqu'au ${reset}, sauf si vous changez d'offre${i.creditsAvailable ? ' ou activez les crédits' : ''}.`)
        : `À 100 %, ${REFUSED.fr[i.metric]} seront refusés jusqu'au ${reset}${i.creditsAvailable ? ', sauf si les crédits sont activés' : ''}.`,
      '',
      `Changer d'offre${i.creditsAvailable ? ' ou gérer les crédits' : ''} : ${i.url}`,
      '',
      'Vous recevez ce message parce que vous êtes propriétaire ou administrateur de cette organisation sur SheepTrack.',
    ];
    return { subject, text: lines.join('\n') };
  }
  const subject = i.level === 100 ? `${i.org}: ${name} quota reached` : `${i.org}: 80% of the ${name} quota used`;
  const lines = [
    'Hello,',
    '',
    i.level === 100
      ? `The organization ${i.org} has reached its monthly ${name} quota: ${used} of ${limit} (month ${i.period}).`
      : `The organization ${i.org} has used 80% of its monthly ${name} quota: ${used} of ${limit} (month ${i.period}).`,
    '',
    i.level === 100
      ? (i.creditsOn
        ? 'Credits are on: collection goes on, and usage beyond the quota is taken from your credit balance.'
        : `${cap(REFUSED.en[i.metric])} are refused until ${reset}, unless you change plan${i.creditsAvailable ? ' or switch credits on' : ''}.`)
      : `At 100%, ${REFUSED.en[i.metric]} will be refused until ${reset}${i.creditsAvailable ? ', unless credits are on' : ''}.`,
    '',
    `Change plan${i.creditsAvailable ? ' or manage credits' : ''}: ${i.url}`,
    '',
    'You get this message because you are an owner or admin of this organization on SheepTrack.',
  ];
  return { subject, text: lines.join('\n') };
}

export interface CreditMailInput { locale: MailLocale; org: string; state: 'low' | 'zero'; balance: number; url: string }

/** Balance e-mails: under 20 % of the last pack bought (`low`), then at or below 0 (`zero`: extra usage stops). */
export function creditMail(i: CreditMailInput): { subject: string; text: string } {
  const n = new Intl.NumberFormat(i.locale === 'fr' ? 'fr-FR' : 'en-US').format(i.balance);
  if (i.locale === 'fr') {
    const lines = [
      'Bonjour,',
      '',
      i.state === 'zero'
        ? `Le solde de crédits de l'organisation ${i.org} est épuisé (${n} points). L'usage au-delà des quotas n'est plus accepté : les données qui dépassent un quota sont refusées jusqu'au mois suivant.`
        : `Le solde de crédits de l'organisation ${i.org} est bas : ${n} points restants. Une fois à zéro, l'usage au-delà des quotas sera refusé.`,
      '',
      `Acheter des crédits : ${i.url}`,
      '',
      'Vous recevez ce message parce que vous êtes propriétaire ou administrateur de cette organisation sur SheepTrack.',
    ];
    return { subject: i.state === 'zero' ? `${i.org} : crédits épuisés` : `${i.org} : solde de crédits bas`, text: lines.join('\n') };
  }
  const lines = [
    'Hello,',
    '',
    i.state === 'zero'
      ? `The credit balance of the organization ${i.org} is used up (${n} points). Usage beyond the quotas is no longer accepted: data over a quota is refused until next month.`
      : `The credit balance of the organization ${i.org} is low: ${n} points left. Once it reaches zero, usage beyond the quotas will be refused.`,
    '',
    `Buy credits: ${i.url}`,
    '',
    'You get this message because you are an owner or admin of this organization on SheepTrack.',
  ];
  return { subject: i.state === 'zero' ? `${i.org}: credits used up` : `${i.org}: credit balance low`, text: lines.join('\n') };
}
