// The report e-mail: a table layout with inline styles (the only thing every mail client agrees on), no script, no remote image.
// Everything that comes from a user (dashboard and widget titles, event names, property values) goes through `esc`.
import { translator, type Lang, type TextKey, type Translate } from './i18n.js';
import { change, type Metric, type WidgetSummary } from './summary.js';
import type { Frequency } from './slots.js';

export interface ReportModel {
  lang: Lang;
  frequency: Frequency;
  dashboardName: string;
  projectName: string;
  orgName: string;
  /** Local calendar days covered, both included. */
  period: { from: { y: number; m: number; d: number }; to: { y: number; m: number; d: number } };
  widgets: WidgetSummary[];
  /** The dashboard has no widget at all (as opposed to widgets that failed). */
  emptyDashboard: boolean;
  openUrl: string;
  /** Null in a test mail: nothing is scheduled by it, so there is nothing to unsubscribe from. */
  unsubscribeUrl: string | null;
  isTest: boolean;
  /**
   * Sent to someone outside the organization: no link into the dashboard (they have no account), their own footer, and `widgets` already
   * leaves out the ones that show personal data (their titles too); `omitted` counts them, for one line that says so.
   */
  external?: boolean;
  omitted?: number;
}
export interface RenderedReport { subject: string; html: string; text: string }

const INK = '#111111', MUTED = '#5c6670', LINE = '#e3e7ea', TEAL = '#007C80', TINT = '#e6f2f2', BG = '#f4f6f7';
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export const esc = (s: string | number | null | undefined): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Strips what would break a header line or a subject (newlines) and caps the length. */
export const oneLine = (s: string, max = 120): string => { const t = s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

function formatter(lang: Lang) {
  const n = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const compact = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const one = new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  return { n, compact, one, date };
}

/** The percent sign, with the narrow no-break space French typography asks for. */
const percentSign = (lang: Lang): string => (lang === 'fr' ? '\u202f%' : '%');

function formatDuration(seconds: number, nf: Intl.NumberFormat): string {
  if (seconds < 60) return `${nf.format(seconds)} s`;
  if (seconds < 3600) return `${nf.format(seconds / 60)} min`;
  return `${nf.format(seconds / 3600)} h`;
}

export function formatValue(v: number | null, fmt: Metric['fmt'], lang: Lang): string {
  if (v === null) return '–';
  const f = formatter(lang);
  switch (fmt) {
    case 'percent': return `${f.one.format(v * 100)}${percentSign(lang)}`;
    case 'duration': return formatDuration(v, f.compact);
    case 'decimal': return f.n.format(v);
    default: return f.n.format(v);
  }
}

export function formatPeriod(p: ReportModel['period'], lang: Lang): string {
  const { date } = formatter(lang);
  const at = (d: { y: number; m: number; d: number }) => date.format(new Date(Date.UTC(d.y, d.m - 1, d.d, 12)));
  const a = at(p.from), b = at(p.to);
  return a === b ? a : `${a} – ${b}`;
}

/** "+12.5 %", "-3 pts", "new": the sign is always written, so the change reads without a colour. */
export function formatChange(m: Metric, lang: Lang, t: Translate): { text: string; arrow: string } | null {
  const c = change(m);
  if (!c) return null;
  if (c.kind === 'new') return { text: t('new'), arrow: '▲' };
  const unit = m.fmt === 'percent' ? ` ${t('pts')}` : percentSign(lang);
  if (c.kind === 'flat') return { text: `0${unit}`, arrow: '▬' };
  const sign = c.amount > 0 ? '+' : '−';
  const body = formatter(lang).one.format(Math.abs(c.amount));
  const suffix = c.kind === 'points' ? ` ${t('pts')}` : percentSign(lang);
  return { text: `${sign}${body}${suffix}`, arrow: c.amount > 0 ? '▲' : '▼' };
}

const TABLE = (margin: number) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:${margin}px;">`;

function changeSpan(ch: { text: string; arrow: string } | null): string {
  if (!ch) return '';
  return ` <span style="color:${MUTED};font-size:12px;white-space:nowrap;">${ch.arrow} ${esc(ch.text)}</span>`;
}

function barHtml(value: number | null, max: number | null): string {
  if (!max || max <= 0 || value === null || value <= 0) return '';
  const width = Math.max(2, Math.round((value / max) * 100));
  return `${TABLE(4)}<tr><td width="${width}%" height="4" style="background:${TEAL};font-size:0;line-height:0;">&nbsp;</td><td style="font-size:0;line-height:0;">&nbsp;</td></tr></table>`;
}

function metricHtml(m: Metric, lang: Lang, t: Translate, max: number | null): string {
  const figure = `<span style="font-weight:600;color:${INK};">${esc(formatValue(m.value, m.fmt, lang))}</span>`;
  const value = figure + changeSpan(formatChange(m, lang, t));
  const tag = m.tag ? `<div style="font-size:12px;color:${MUTED};">${esc(m.tag)}</div>` : '';
  const label = `<td style="padding:6px 0;border-top:1px solid ${LINE};font-size:14px;color:${INK};">${esc(m.label)}${tag}${barHtml(m.value, max)}</td>`;
  const right = `<td align="right" valign="top" style="padding:6px 0 6px 12px;border-top:1px solid ${LINE};font-size:14px;white-space:nowrap;">${value}</td>`;
  return `<tr>${label}${right}</tr>`;
}

/** Widgets that show a single line instead of figures: why there are none. */
const NOTE_OF: Record<WidgetSummary['state'], TextKey | null> = { ok: null, empty: 'empty', unavailable: 'unavailable', denied: 'denied' };

const maxOf = (rows: Metric[]): number => Math.max(0, ...rows.map((r) => r.value ?? 0));
const note = (text: string): string => `<p style="margin:8px 0 0;font-size:14px;color:${MUTED};">${esc(text)}</p>`;

function headlineHtml(h: Metric | undefined, lang: Lang, t: Translate): string {
  if (!h) return '';
  const ch = formatChange(h, lang, t);
  const delta = ch ? ` · ${ch.arrow} ${esc(ch.text)}` : '';
  const figure = `<div style="margin-top:6px;font-size:30px;line-height:36px;font-weight:700;color:${INK};">${esc(formatValue(h.value, h.fmt, lang))}</div>`;
  return `${figure}<div style="font-size:13px;color:${MUTED};">${esc(h.label)}${delta}</div>`;
}

function rowsHtml(rows: Metric[], max: number | null, lang: Lang, t: Translate, margin: number): string {
  return `${TABLE(margin)}${rows.map((r) => metricHtml(r, lang, t, max)).join('')}</table>`;
}

/** The note of a widget without figures; outside the organization "open the dashboard" means nothing. */
const noteKey = (w: WidgetSummary, external: boolean): TextKey | null => (external && w.state === 'unavailable' ? 'unavailable.external' : NOTE_OF[w.state]);

function widgetBody(w: WidgetSummary, lang: Lang, t: Translate, external = false): string {
  const instead = noteKey(w, external);
  if (instead) return note(t(instead));
  const barMax = w.bars ? maxOf(w.rows) : null;
  const rows = w.rows.length ? rowsHtml(w.rows, barMax, lang, t, 10) : '';
  const lists = w.lists.map((l) => `<div style="margin-top:12px;font-size:12px;font-weight:600;color:${MUTED};">${esc(l.title)}</div>${rowsHtml(l.rows, maxOf(l.rows), lang, t, 4)}`).join('');
  return headlineHtml(w.headline, lang, t) + rows + lists;
}

function widgetHtml(w: WidgetSummary, lang: Lang, t: Translate, external = false): string {
  const head = `<div style="font-size:13px;font-weight:600;color:${MUTED};letter-spacing:.02em;">${esc(w.title)}</div>`;
  return `<tr><td style="padding:16px 20px;border:1px solid ${LINE};border-radius:8px;background:#ffffff;">${head}${widgetBody(w, lang, t, external)}</td></tr><tr><td height="12" style="font-size:0;line-height:0;">&nbsp;</td></tr>`;
}

const SPACER = '<tr><td height="12" style="font-size:0;line-height:0;">&nbsp;</td></tr>';

function testBanner(m: ReportModel, t: Translate): string {
  if (!m.isTest) return '';
  return `<tr><td style="padding:10px 14px;margin-bottom:12px;background:${TINT};border-radius:8px;font-size:13px;color:${INK};">${esc(t('test'))}</td></tr>${SPACER}`;
}

function unsubscribeLink(m: ReportModel, t: Translate): string {
  if (!m.unsubscribeUrl) return '';
  return `<br><a href="${esc(m.unsubscribeUrl)}" style="color:${MUTED};text-decoration:underline;">${esc(t('unsubscribe'))}</a>`;
}

function widgetsHtml(m: ReportModel, t: Translate): string {
  const omitted = m.external && m.omitted ? `<tr><td style="padding:0 4px 12px;font-size:13px;color:${MUTED};">${esc(t('omitted.external'))}</td></tr>` : '';
  if (!m.emptyDashboard) return omitted + m.widgets.map((w) => widgetHtml(w, m.lang, t, m.external)).join('');
  return `<tr><td style="padding:16px 20px;border:1px solid ${LINE};border-radius:8px;background:#ffffff;font-size:14px;color:${MUTED};">${esc(t('empty.dashboard'))}</td></tr>`;
}

export function renderReport(m: ReportModel): RenderedReport {
  const t = translator(m.lang);
  const period = formatPeriod(m.period, m.lang);
  const dashboard = oneLine(m.dashboardName, 80);
  const subject = t(m.isTest ? 'subject.test' : 'subject', { dashboard, period });
  const anyChange = m.widgets.some((w) => w.headline?.previous !== undefined || w.rows.some((r) => r.previous !== undefined));
  const compare = anyChange ? `<div style="font-size:12px;color:${MUTED};margin-top:2px;">${esc(t('compare'))}</div>` : '';
  const eyebrow = esc(t('eyebrow', { project: oneLine(m.projectName, 60) }));
  const footer = esc(t(m.external ? 'footer.external' : 'footer', { org: oneLine(m.orgName, 60) }));
  const cta = m.external ? '' : `<tr><td align="left" style="padding:8px 4px 20px;"><a href="${esc(m.openUrl)}" style="display:inline-block;padding:11px 20px;background:${TEAL};color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">${esc(t('cta'))}</a></td></tr>`;

  const html = `<!doctype html>
<html lang="${m.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${BG};font-family:${FONT};color:${INK};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
${testBanner(m, t)}
<tr><td style="padding:0 4px 16px;">
<div style="font-size:12px;color:${MUTED};letter-spacing:.04em;text-transform:uppercase;">${eyebrow}</div>
<h1 style="margin:6px 0 4px;font-size:24px;line-height:30px;color:${INK};">${esc(dashboard)}</h1>
<div style="font-size:14px;color:${MUTED};">${esc(t(m.frequency))} · ${esc(t('period', { period }))}</div>
${compare}
</td></tr>
${widgetsHtml(m, t)}
${cta}
<tr><td style="padding:12px 4px;border-top:1px solid ${LINE};font-size:12px;line-height:18px;color:${MUTED};">${footer}${unsubscribeLink(m, t)}</td></tr>
</table></td></tr></table></body></html>`;

  return { subject, html, text: renderText(m, t, period, subject) };
}

function textRow(m: Metric, lang: Lang, t: Translate): string {
  const ch = formatChange(m, lang, t);
  const delta = ch ? ` (${ch.text})` : '';
  const tag = m.tag ? ` - ${m.tag}` : '';
  return `  ${t('line', { label: m.label, value: formatValue(m.value, m.fmt, lang) })}${delta}${tag}`;
}

function widgetText(w: WidgetSummary, lang: Lang, t: Translate, external = false): string[] {
  const out = [w.title];
  const instead = noteKey(w, external);
  if (instead) return [...out, `  ${t(instead)}`];
  if (w.headline) out.push(textRow(w.headline, lang, t));
  for (const r of w.rows) out.push(textRow(r, lang, t));
  for (const l of w.lists) out.push(`  ${l.title}`, ...l.rows.map((r) => `  ${textRow(r, lang, t)}`));
  return out;
}

function renderText(m: ReportModel, t: Translate, period: string, subject: string): string {
  const out: string[] = [];
  if (m.isTest) out.push(t('test'), '');
  out.push(subject, `${t(m.frequency)} - ${t('period', { period })}`, '');
  if (m.emptyDashboard) out.push(t('empty.dashboard'), '');
  if (m.external && m.omitted) out.push(t('omitted.external'), '');
  for (const w of m.widgets) out.push(...widgetText(w, m.lang, t, m.external), '');
  const unsub = m.unsubscribeUrl ? [t('line', { label: t('unsubscribe'), value: m.unsubscribeUrl })] : [];
  if (!m.external) out.push(t('line', { label: t('cta'), value: m.openUrl }), '');
  out.push(t(m.external ? 'footer.external' : 'footer', { org: oneLine(m.orgName, 60) }), ...unsub);
  return out.join('\n');
}
