// The report e-mail: a table layout with inline styles (the only thing every mail client agrees on), no script, no remote image.
// Everything that comes from a user (dashboard and widget titles, event names, property values) goes through `esc`.
import { translator, type Lang, type Translate } from './i18n.js';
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
}
export interface RenderedReport { subject: string; html: string; text: string }

const INK = '#111111', MUTED = '#5c6670', LINE = '#e3e7ea', TEAL = '#007C80', TINT = '#e6f2f2', BG = '#f4f6f7';
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Strips what would break a header line or a subject (newlines) and caps the length. */
export const oneLine = (s: string, max = 120): string => { const t = s.replace(/[\r\n\u2028\u2029]+/g, ' ').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };

function formatter(lang: Lang) {
  const n = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const compact = new Intl.NumberFormat(lang, { maximumFractionDigits: 1 });
  const one = new Intl.NumberFormat(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(lang, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
  return { n, compact, one, date };
}

export function formatValue(v: number | null, fmt: Metric['fmt'], lang: Lang): string {
  if (v === null) return '–';
  const f = formatter(lang);
  switch (fmt) {
    case 'percent': return `${f.one.format(v * 100)}${lang === 'fr' ? '\u202f%' : '%'}`;
    case 'duration': return v < 60 ? `${f.compact.format(v)} s` : v < 3600 ? `${f.compact.format(v / 60)} min` : `${f.compact.format(v / 3600)} h`;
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
  if (c.kind === 'flat') return { text: m.fmt === 'percent' ? `0 ${t('pts')}` : `0${lang === 'fr' ? '\u202f%' : '%'}`, arrow: '▬' };
  const f = formatter(lang);
  const sign = c.amount > 0 ? '+' : '−';
  const body = f.one.format(Math.abs(c.amount));
  return { text: c.kind === 'points' ? `${sign}${body} ${t('pts')}` : `${sign}${body}${lang === 'fr' ? '\u202f%' : '%'}`, arrow: c.amount > 0 ? '▲' : '▼' };
}

function metricHtml(m: Metric, lang: Lang, t: Translate, max: number | null): string {
  const ch = formatChange(m, lang, t);
  const value = `<span style="font-weight:600;color:${INK};">${esc(formatValue(m.value, m.fmt, lang))}</span>${ch ? ` <span style="color:${MUTED};font-size:12px;white-space:nowrap;">${ch.arrow} ${esc(ch.text)}</span>` : ''}`;
  const bar = max && max > 0 && m.value !== null && m.value > 0
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:4px;"><tr><td width="${Math.max(2, Math.round((m.value / max) * 100))}%" height="4" style="background:${TEAL};font-size:0;line-height:0;">&nbsp;</td><td style="font-size:0;line-height:0;">&nbsp;</td></tr></table>`
    : '';
  return `<tr><td style="padding:6px 0;border-top:1px solid ${LINE};font-size:14px;color:${INK};">${esc(m.label)}${m.tag ? `<div style="font-size:12px;color:${MUTED};">${esc(m.tag)}</div>` : ''}${bar}</td><td align="right" valign="top" style="padding:6px 0 6px 12px;border-top:1px solid ${LINE};font-size:14px;white-space:nowrap;">${value}</td></tr>`;
}

function widgetHtml(w: WidgetSummary, lang: Lang, t: Translate): string {
  const head = `<div style="font-size:13px;font-weight:600;color:${MUTED};letter-spacing:.02em;">${esc(w.title)}</div>`;
  let body: string;
  if (w.state === 'unavailable') body = `<p style="margin:8px 0 0;font-size:14px;color:${MUTED};">${esc(t('unavailable'))}</p>`;
  else if (w.state === 'empty') body = `<p style="margin:8px 0 0;font-size:14px;color:${MUTED};">${esc(t('empty'))}</p>`;
  else {
    const h = w.headline;
    const ch = h ? formatChange(h, lang, t) : null;
    const headline = h
      ? `<div style="margin-top:6px;font-size:30px;line-height:36px;font-weight:700;color:${INK};">${esc(formatValue(h.value, h.fmt, lang))}</div><div style="font-size:13px;color:${MUTED};">${esc(h.label)}${ch ? ` · ${ch.arrow} ${esc(ch.text)}` : ''}</div>`
      : '';
    const max = w.bars ? Math.max(0, ...w.rows.map((r) => r.value ?? 0)) : null;
    const rows = w.rows.length ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:10px;">${w.rows.map((r) => metricHtml(r, lang, t, max)).join('')}</table>` : '';
    const lists = w.lists.map((l) => {
      const mx = Math.max(0, ...l.rows.map((r) => r.value ?? 0));
      return `<div style="margin-top:12px;font-size:12px;font-weight:600;color:${MUTED};">${esc(l.title)}</div><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin-top:4px;">${l.rows.map((r) => metricHtml(r, lang, t, mx)).join('')}</table>`;
    }).join('');
    body = headline + rows + lists;
  }
  return `<tr><td style="padding:16px 20px;border:1px solid ${LINE};border-radius:8px;background:#ffffff;">${head}${body}</td></tr><tr><td height="12" style="font-size:0;line-height:0;">&nbsp;</td></tr>`;
}

export function renderReport(m: ReportModel): RenderedReport {
  const t = translator(m.lang);
  const period = formatPeriod(m.period, m.lang);
  const dashboard = oneLine(m.dashboardName, 80);
  const subject = t(m.isTest ? 'subject.test' : 'subject', { dashboard, period });
  const anyChange = m.widgets.some((w) => w.headline?.previous !== undefined || w.rows.some((r) => r.previous !== undefined));

  const widgets = m.emptyDashboard
    ? `<tr><td style="padding:16px 20px;border:1px solid ${LINE};border-radius:8px;background:#ffffff;font-size:14px;color:${MUTED};">${esc(t('empty.dashboard'))}</td></tr>`
    : m.widgets.map((w) => widgetHtml(w, m.lang, t)).join('');

  const html = `<!doctype html>
<html lang="${m.lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:${BG};font-family:${FONT};color:${INK};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BG};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;">
${m.isTest ? `<tr><td style="padding:10px 14px;margin-bottom:12px;background:${TINT};border-radius:8px;font-size:13px;color:${INK};">${esc(t('test'))}</td></tr><tr><td height="12" style="font-size:0;line-height:0;">&nbsp;</td></tr>` : ''}
<tr><td style="padding:0 4px 16px;">
<div style="font-size:12px;color:${MUTED};letter-spacing:.04em;text-transform:uppercase;">${esc(t('eyebrow', { project: oneLine(m.projectName, 60) }))}</div>
<h1 style="margin:6px 0 4px;font-size:24px;line-height:30px;color:${INK};">${esc(dashboard)}</h1>
<div style="font-size:14px;color:${MUTED};">${esc(t(m.frequency))} · ${esc(t('period', { period }))}</div>
${anyChange ? `<div style="font-size:12px;color:${MUTED};margin-top:2px;">${esc(t('compare'))}</div>` : ''}
</td></tr>
${widgets}
<tr><td align="left" style="padding:8px 4px 20px;"><a href="${esc(m.openUrl)}" style="display:inline-block;padding:11px 20px;background:${TEAL};color:#ffffff;text-decoration:none;border-radius:8px;font-size:14px;font-weight:600;">${esc(t('cta'))}</a></td></tr>
<tr><td style="padding:12px 4px;border-top:1px solid ${LINE};font-size:12px;line-height:18px;color:${MUTED};">${esc(t('footer', { org: oneLine(m.orgName, 60) }))}${m.unsubscribeUrl ? `<br><a href="${esc(m.unsubscribeUrl)}" style="color:${MUTED};text-decoration:underline;">${esc(t('unsubscribe'))}</a>` : ''}</td></tr>
</table></td></tr></table></body></html>`;

  return { subject, html, text: renderText(m, t, period, subject) };
}

function textRow(m: Metric, lang: Lang, t: Translate): string {
  const ch = formatChange(m, lang, t);
  return `  ${m.label}: ${formatValue(m.value, m.fmt, lang)}${ch ? ` (${ch.text})` : ''}${m.tag ? ` - ${m.tag}` : ''}`;
}

function renderText(m: ReportModel, t: Translate, period: string, subject: string): string {
  const out: string[] = [];
  if (m.isTest) out.push(t('test'), '');
  out.push(subject, `${t(m.frequency)} - ${t('period', { period })}`, '');
  if (m.emptyDashboard) out.push(t('empty.dashboard'), '');
  for (const w of m.widgets) {
    out.push(w.title);
    if (w.state === 'unavailable') out.push(`  ${t('unavailable')}`);
    else if (w.state === 'empty') out.push(`  ${t('empty')}`);
    else {
      if (w.headline) out.push(textRow(w.headline, m.lang, t));
      for (const r of w.rows) out.push(textRow(r, m.lang, t));
      for (const l of w.lists) { out.push(`  ${l.title}`); for (const r of l.rows) out.push(`  ${textRow(r, m.lang, t)}`); }
    }
    out.push('');
  }
  out.push(`${t('cta')}: ${m.openUrl}`, '', t('footer', { org: oneLine(m.orgName, 60) }), ...(m.unsubscribeUrl ? [`${t('unsubscribe')}: ${m.unsubscribeUrl}`] : []));
  return out.join('\n');
}
