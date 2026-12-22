import { HttpErrorResponse } from '@angular/common/http';
import type { Dashboard } from '../../core/api-analytics';
import type { AlertBody, AlertCondition, AlertDefinition, AlertFunnel, AlertMetric, AlertRule, AlertWindow } from './alerts.api';

/** What the form holds: text as typed, until it is checked and turned into a request. */
export interface AlertDraft {
  name: string; enabled: boolean;
  metric: AlertMetric; eventName: string; urlContains: string; environment: 'both' | 'prod' | 'dev';
  /** Funnel picked from the dashboards ("<dashboardId>/<widgetId>"), or the copy an alert already holds. */
  funnelKey: string; funnel: AlertFunnel | null;
  condition: AlertCondition; threshold: string; window: AlertWindow;
  emailUserIds: string[];
  /** Typed addresses only: an address already saved is never sent back to the browser (only its host). */
  slackUrl: string; webhookUrl: string;
  /** Editing: the saved address is to be taken off (sent as an empty address). */
  removeSlack: boolean; removeWebhook: boolean;
}

export const MAX_NAME = 100;
export const MAX_RECIPIENTS = 20;
export const MAX_URL = 500;

export const emptyDraft = (): AlertDraft => ({
  name: '', enabled: true, metric: 'js_errors', eventName: '', urlContains: '', environment: 'prod', funnelKey: '', funnel: null,
  condition: 'above', threshold: '', window: 'hour', emailUserIds: [], slackUrl: '', webhookUrl: '', removeSlack: false, removeWebhook: false,
});

export const draftOf = (r: AlertRule): AlertDraft => ({
  name: r.name, enabled: r.enabled, metric: r.metric, eventName: r.eventName ?? '', urlContains: r.urlContains ?? '', environment: r.environment ?? 'both',
  funnelKey: '', funnel: r.funnel, condition: r.condition, threshold: String(r.threshold), window: r.window, emailUserIds: [...r.emailUserIds], slackUrl: '', webhookUrl: '', removeSlack: false, removeWebhook: false,
});

export const isPercentCondition = (c: AlertCondition): boolean => c === 'drop_pct' || c === 'rise_pct';

/** Threshold typed in the form, or null when it is not a number (an empty field is not 0). */
export function parseThreshold(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (!t || !/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Why a threshold cannot be used (message key), or null. Same bounds as the server. */
export function thresholdKey(metric: AlertMetric, condition: AlertCondition, threshold: number | null): string | null {
  if (threshold === null) return 'alerts.invalid.threshold';
  if (condition === 'drop_pct') return threshold > 0 && threshold <= 100 ? null : 'alerts.invalid.drop';
  if (condition === 'rise_pct') return threshold > 0 && threshold <= 100_000 ? null : 'alerts.invalid.rise';
  if (metric === 'funnel_conversion') return threshold >= 0 && threshold <= 100 ? null : 'alerts.invalid.rate';
  return threshold >= 0 && threshold <= 1e12 ? null : threshold < 0 ? 'alerts.invalid.negative' : 'alerts.invalid.threshold';
}

/** The definition the draft describes, or null while it is incomplete or wrong (the live preview waits for a valid one). */
export function definitionOf(d: AlertDraft): AlertDefinition | null {
  const threshold = parseThreshold(d.threshold);
  if (thresholdKey(d.metric, d.condition, threshold) !== null) return null;
  if (d.metric === 'event_count' && !d.eventName.trim()) return null;
  if (d.metric === 'funnel_conversion' && !d.funnel) return null;
  return {
    metric: d.metric,
    eventName: d.metric === 'event_count' ? d.eventName.trim() : null,
    urlContains: d.metric === 'pageviews' ? d.urlContains.trim() || null : null,
    environment: d.environment === 'both' ? null : d.environment,
    funnel: d.metric === 'funnel_conversion' ? d.funnel : null,
    condition: d.condition, threshold: threshold!, window: d.window,
  };
}

export type DraftErrors = Partial<Record<'name' | 'eventName' | 'funnel' | 'threshold' | 'channels' | 'slackUrl' | 'webhookUrl', string>>;

/** The request for a draft, or the message key of each field that is wrong. `rule`: the alert being edited (its saved addresses count as channels). */
export function bodyOf(d: AlertDraft, rule?: AlertRule | null): { body: AlertBody; errors?: undefined } | { body?: undefined; errors: DraftErrors } {
  const errors = draftErrors(d, rule);
  if (Object.keys(errors).length) return { errors };
  const def = definitionOf(d)!;
  return {
    body: {
      name: d.name.trim(), enabled: d.enabled, ...def, emailUserIds: d.emailUserIds,
      ...targetPatch('slackUrl', d.slackUrl, !!rule?.slack, d.removeSlack),
      ...targetPatch('webhookUrl', d.webhookUrl, !!rule?.webhook, d.removeWebhook),
    },
  };
}

/** Whether an address is set after the save: typed now, or saved before and not removed. */
const hasTarget = (typed: string, saved: boolean, removed: boolean): boolean => !!typed.trim() || (saved && !removed);

/** The message key of each field of a draft that cannot be sent. */
function draftErrors(d: AlertDraft, rule?: AlertRule | null): DraftErrors {
  const errors: DraftErrors = {};
  const name = d.name.trim();
  if (!name || name.length > MAX_NAME || /[\u0000-\u001f\u007f]/.test(name)) errors.name = 'alerts.invalid.name';
  const tk = thresholdKey(d.metric, d.condition, parseThreshold(d.threshold));
  if (tk) errors.threshold = tk;
  if (d.metric === 'event_count' && !d.eventName.trim()) errors.eventName = 'alerts.invalid.eventName';
  if (d.metric === 'funnel_conversion' && !d.funnel) errors.funnel = 'alerts.invalid.funnel';
  if (d.slackUrl.trim().length > MAX_URL) errors.slackUrl = 'alerts.invalid.url';
  if (d.webhookUrl.trim().length > MAX_URL) errors.webhookUrl = 'alerts.invalid.url';
  const hasSlack = hasTarget(d.slackUrl, !!rule?.slack, d.removeSlack);
  const hasWebhook = hasTarget(d.webhookUrl, !!rule?.webhook, d.removeWebhook);
  if (!d.emailUserIds.length && !hasSlack && !hasWebhook) errors.channels = 'alerts.invalid.channels';
  return errors;
}

/** The address as the request carries it: the typed one, `''` to remove a saved one, nothing to leave it as it is. */
function targetPatch<K extends 'slackUrl' | 'webhookUrl'>(field: K, typed: string, saved: boolean, removed: boolean): Partial<Record<K, string>> {
  const url = typed.trim();
  if (url) return { [field]: url } as Record<K, string>;
  if (saved && removed) return { [field]: '' } as Record<K, string>;
  return {};
}

export interface FunnelOption { key: string; label: string; funnel: AlertFunnel }

/** Funnels saved in the project's dashboards (widgets of type funnel with at least two steps), labelled "Dashboard · widget title". */
export function funnelOptions(dashboards: Dashboard[]): FunnelOption[] {
  const out: FunnelOption[] = [];
  for (const d of dashboards) for (const w of d.widgets ?? []) {
    const steps = (w.params as { steps?: AlertFunnel['steps'] }).steps;
    if (w.type !== 'funnel' || !Array.isArray(steps) || steps.length < 2 || !w.id) continue;
    const p = w.params as { windowSeconds?: number; order?: 'strict' | 'loose' };
    out.push({ key: `${d.id}/${w.id}`, label: `${d.name} · ${w.title}`, funnel: { steps, ...(p.windowSeconds ? { windowSeconds: p.windowSeconds } : {}), ...(p.order ? { order: p.order } : {}) } });
  }
  return out;
}

/** "Checkout: cart → paid", the steps of a funnel as one line. */
export const funnelSummary = (f: AlertFunnel | null | undefined): string => (f?.steps ?? []).map((s) => s.event).join(' → ');

export type RuleStatus = 'firing' | 'ok' | 'unknown' | 'paused';
export const statusOf = (r: AlertRule): RuleStatus => (!r.enabled ? 'paused' : r.state);

/** Message key for a code the server gave for a failed delivery, test or evaluation. */
export function reasonKey(code: string | null | undefined): { key: string; params?: Record<string, string> } {
  if (!code) return { key: 'alerts.err.failed' };
  const http = /^http_(\d{3})$/.exec(code);
  if (http) return { key: 'alerts.err.http', params: { code: http[1] } };
  return { key: ['blocked_address', 'unresolved', 'redirect', 'timeout', 'network', 'response_too_large', 'smtp_error', 'smtp_not_configured', 'no_recipient', 'not_configured', 'too_many_tests', 'https_required', 'invalid_url', 'credentials_in_url', 'busy', 'invalid_rule', 'module_required'].includes(code) ? `alerts.err.${code}` : 'alerts.err.failed' };
}

/** A refused save as a message key, with the field it belongs to when the server named one. */
export function saveError(e: unknown): { key: string; field?: keyof DraftErrors } {
  if (!(e instanceof HttpErrorResponse)) return { key: 'alerts.saveFailed' };
  if (e.status === 402) return { key: 'alerts.err.module_required' };
  const body = (e.error ?? {}) as { field?: string; reason?: string };
  if (e.status === 400 && body.reason === 'limit') return { key: 'alerts.err.limit' };
  if (e.status === 400 && body.field) {
    const map: Record<string, { key: string; field: keyof DraftErrors }> = {
      eventName: { key: 'alerts.invalid.eventName', field: 'eventName' }, funnel: { key: 'alerts.invalid.funnel', field: 'funnel' }, threshold: { key: 'alerts.invalid.threshold', field: 'threshold' },
      emailUserIds: { key: 'alerts.invalid.recipients', field: 'channels' },
      slackUrl: { key: body.reason ? reasonKey(body.reason).key : 'alerts.invalid.url', field: 'slackUrl' }, webhookUrl: { key: body.reason ? reasonKey(body.reason).key : 'alerts.invalid.url', field: 'webhookUrl' },
    };
    if (map[body.field]) return map[body.field];
  }
  return { key: 'alerts.saveFailed' };
}
