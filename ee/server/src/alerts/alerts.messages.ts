// Texts of the notices (e-mail and Slack), in French and English. The recipient's language decides; English when it is not known.
import type { AlertWindow, Condition, Metric } from './alerts.logic.js';

export type Lang = 'fr' | 'en';
export type NoticeKind = 'fired' | 'resolved' | 'test';

export const langOf = (v: string | null | undefined): Lang => (v === 'fr' ? 'fr' : 'en');

export interface NoticeCtx {
  kind: NoticeKind;
  rule: { name: string; metric: Metric; eventName?: string | null; urlContains?: string | null; condition: Condition; threshold: number; window: AlertWindow };
  project: string;
  value: number | null;
  previous: number | null;
  changePct: number | null;
  link: string;
  /** A test sent before the alert exists: only the greeting, since no real definition is behind it. */
  generic?: boolean;
}

const T = {
  en: {
    fired: 'Alert', resolved: 'Back to normal', test: 'Test',
    firedLead: '{name} was triggered on {project}.', resolvedLead: '{name} is back to normal on {project}.', testLead: 'This is a test message for the alert "{name}" on {project}. Nothing is wrong.',
    window: { hour: 'over the last hour', day: 'over the last 24 hours' },
    metric: { event_count: 'Event "{e}"', pageviews: 'Page views', pageviewsUrl: 'Page views of URLs containing "{u}"', js_errors: 'JavaScript errors', unique_visitors: 'Unique visitors', funnel_conversion: 'Funnel conversion' },
    cond: { above: 'above {t}', below: 'below {t}', drop_pct: 'a drop of at least {t}% compared with the previous period', rise_pct: 'a rise of at least {t}% compared with the previous period' },
    current: 'Current value', previous: 'Previous period', condition: 'Triggers on', open: 'Open the project', unknown: 'no data',
    pctNote: 'Funnel conversion counts the people who entered the funnel in the period that ended one period ago, so they had time to finish.',
  },
  fr: {
    fired: 'Alerte', resolved: 'Retour à la normale', test: 'Test',
    firedLead: '{name} s’est déclenchée sur {project}.', resolvedLead: '{name} est revenue à la normale sur {project}.', testLead: 'Ceci est un message de test de l’alerte « {name} » sur {project}. Il n’y a aucun problème.',
    window: { hour: 'sur la dernière heure', day: 'sur les dernières 24 heures' },
    metric: { event_count: 'Événement « {e} »', pageviews: 'Pages vues', pageviewsUrl: 'Pages vues des URL contenant « {u} »', js_errors: 'Erreurs JavaScript', unique_visitors: 'Visiteurs uniques', funnel_conversion: 'Conversion de l’entonnoir' },
    cond: { above: 'au-dessus de {t}', below: 'en dessous de {t}', drop_pct: 'une baisse d’au moins {t} % par rapport à la période précédente', rise_pct: 'une hausse d’au moins {t} % par rapport à la période précédente' },
    current: 'Valeur actuelle', previous: 'Période précédente', condition: 'Se déclenche sur', open: 'Ouvrir le projet', unknown: 'pas de données',
    pctNote: 'La conversion de l’entonnoir compte les personnes entrées dans l’entonnoir pendant la période qui s’est terminée il y a une période : elles ont eu le temps de finir.',
  },
} as const;

/** "Label: value", with the space French puts before the colon. */
const line = (lang: Lang, label: string, value: string): string => `${label}${lang === 'fr' ? ' ' : ''}: ${value}`;
const fill = (s: string, p: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k: string) => p[k] ?? `{${k}}`);

/** 1234.5 -> "1,234.5" / "1 234,5"; a funnel rate carries its percent sign. */
export function formatValue(lang: Lang, metric: Metric, v: number | null): string {
  if (v === null) return T[lang].unknown;
  const n = new Intl.NumberFormat(lang, { maximumFractionDigits: metric === 'funnel_conversion' ? 1 : 2 }).format(v);
  if (metric !== 'funnel_conversion') return n;
  return lang === 'fr' ? `${n} %` : `${n}%`;
}

export function describeMetric(lang: Lang, r: NoticeCtx['rule']): string {
  const labels = T[lang].metric;
  const label = r.metric === 'pageviews' && r.urlContains ? labels.pageviewsUrl : labels[r.metric];
  return fill(label, { e: r.eventName ?? '', u: r.urlContains ?? '' });
}

export function describeCondition(lang: Lang, r: NoticeCtx['rule']): string {
  const t = r.condition === 'above' || r.condition === 'below'
    ? formatValue(lang, r.metric, r.threshold)
    : new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(r.threshold);
  return fill(T[lang].cond[r.condition], { t });
}

/** First line of a notice: what happened, to which alert. */
function leadOf(lang: Lang, c: NoticeCtx): string {
  const t = T[lang];
  let lead: string = t.resolvedLead;
  if (c.kind === 'test') lead = t.testLead;
  else if (c.kind === 'fired') lead = t.firedLead;
  return fill(lead, { name: c.rule.name, project: c.project });
}

/** " (+12.5 %)": the change against the previous period, or nothing without a baseline. */
function changeSuffix(lang: Lang, changePct: number | null): string {
  if (changePct === null) return '';
  const sign = changePct > 0 ? '+' : '';
  const num = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(changePct);
  const unit = lang === 'fr' ? ' %' : '%';
  return ` (${sign}${num}${unit})`;
}

/** Plain-text body lines shared by the e-mail and the Slack message. */
function lines(lang: Lang, c: NoticeCtx): string[] {
  const t = T[lang];
  if (c.generic) return [fill(t.testLead, { name: c.rule.name, project: c.project })];
  const pct = c.rule.condition === 'drop_pct' || c.rule.condition === 'rise_pct';
  const out = [
    leadOf(lang, c),
    '',
    `${describeMetric(lang, c.rule)} ${t.window[c.rule.window]}`,
    line(lang, t.current, formatValue(lang, c.rule.metric, c.value)),
  ];
  if (pct) out.push(line(lang, t.previous, `${formatValue(lang, c.rule.metric, c.previous)}${changeSuffix(lang, c.changePct)}`));
  out.push(line(lang, t.condition, describeCondition(lang, c.rule)));
  if (c.rule.metric === 'funnel_conversion') out.push('', t.pctNote);
  return out;
}

export const subjectOf = (lang: Lang, c: NoticeCtx): string => `[SheepTrack] ${line(lang, T[lang][c.kind], c.rule.name)} (${c.project})`;

export function renderEmail(lang: Lang, c: NoticeCtx): { subject: string; text: string } {
  return { subject: subjectOf(lang, c), text: [...lines(lang, c), '', line(lang, T[lang].open, c.link), ''].join('\n') };
}

/** Slack escapes: a name typed by a member must not become a mention (<!channel>) or a link. */
const SLACK_ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
const slackEscape = (s: string): string => s.replace(/[&<>]/g, (ch) => SLACK_ENTITIES[ch]);

/** Slack mrkdwn: the first line in bold, the link as a Slack link. */
export function renderSlack(lang: Lang, c: NoticeCtx): string {
  const safe: NoticeCtx = {
    ...c, project: slackEscape(c.project),
    rule: { ...c.rule, name: slackEscape(c.rule.name), eventName: c.rule.eventName ? slackEscape(c.rule.eventName) : c.rule.eventName, urlContains: c.rule.urlContains ? slackEscape(c.rule.urlContains) : c.rule.urlContains },
  };
  const [first, ...rest] = lines(lang, safe);
  return [`*${line(lang, T[lang][c.kind], safe.rule.name)}*`, first, ...rest, '', `<${c.link}|${T[lang].open}>`].join('\n');
}
