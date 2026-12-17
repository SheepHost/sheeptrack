import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { apiUrl, seg } from '../../core/api';

export const ALERT_METRICS = ['event_count', 'pageviews', 'js_errors', 'unique_visitors', 'funnel_conversion'] as const;
export type AlertMetric = (typeof ALERT_METRICS)[number];
export const ALERT_CONDITIONS = ['above', 'below', 'drop_pct', 'rise_pct'] as const;
export type AlertCondition = (typeof ALERT_CONDITIONS)[number];
export const ALERT_WINDOWS = ['hour', 'day'] as const;
export type AlertWindow = (typeof ALERT_WINDOWS)[number];
export type AlertChannel = 'email' | 'slack' | 'webhook';

/** Funnel an alert watches: a copy of the steps (and conversion window / order) of a funnel saved in a dashboard. */
export interface AlertFunnel { steps: { event: string; properties?: unknown[]; optional?: boolean }[]; windowSeconds?: number; order?: 'strict' | 'loose' }
export interface ChannelStatus { lastSentAt?: string; lastAttemptAt?: string; lastError?: string | null }
export interface AlertRule {
  id: string; projectId: string; name: string; enabled: boolean;
  metric: AlertMetric; eventName: string | null; urlContains: string | null; environment: 'prod' | 'dev' | null; funnel: AlertFunnel | null;
  condition: AlertCondition; threshold: number; window: AlertWindow;
  emailUserIds: string[];
  /** Only the host of the address is ever sent back. */
  slack: { host: string | null } | null; webhook: { host: string | null } | null;
  state: 'unknown' | 'ok' | 'firing'; stateSince: string | null;
  lastValue: number | null; lastPrevious: number | null; lastEvaluatedAt: string | null; lastEvalError: string | null;
  delivery: Partial<Record<AlertChannel, ChannelStatus>>; pendingDelivery: boolean;
  createdAt: string; updatedAt: string;
}
/** Answer of a create, or of an update that adds the first webhook: carries the signing secret, shown this once. */
export type AlertSaved = AlertRule & { webhookSecret?: string };

/** What a member writes (POST) or changes (PATCH). `slackUrl` / `webhookUrl`: left out keeps the address, empty removes it. */
export interface AlertBody {
  name: string; enabled: boolean; metric: AlertMetric; eventName: string | null; urlContains: string | null; environment: 'prod' | 'dev' | null; funnel: AlertFunnel | null;
  condition: AlertCondition; threshold: number; window: AlertWindow; emailUserIds: string[]; slackUrl?: string; webhookUrl?: string;
}
export type AlertDefinition = Pick<AlertBody, 'metric' | 'eventName' | 'urlContains' | 'environment' | 'funnel' | 'condition' | 'threshold' | 'window'>;
export interface AlertPreview { value: number | null; previous: number | null; changePct: number | null; wouldFire: boolean | null; evaluatedAt: string }
export type AlertTestResult = { ok: true } | { ok: false; code: string };
export interface AlertRecipient { userId: string; email: string; name: string | null; role: string }
export interface AlertTestBody { channel: AlertChannel; alertId?: string; name?: string; emailUserIds?: string[]; slackUrl?: string; webhookUrl?: string }

@Injectable({ providedIn: 'root' })
export class AlertsApi {
  private readonly http = inject(HttpClient);
  private readonly u = (p: string, path = '') => apiUrl(`/projects/${seg(p)}/alerts${path}`);
  list(p: string) { return this.http.get<AlertRule[]>(this.u(p)); }
  recipients(p: string) { return this.http.get<AlertRecipient[]>(this.u(p, '/recipients')); }
  create(p: string, body: AlertBody) { return this.http.post<AlertSaved>(this.u(p), body); }
  update(p: string, id: string, body: Partial<AlertBody>) { return this.http.patch<AlertSaved>(this.u(p, `/${seg(id)}`), body); }
  remove(p: string, id: string) { return this.http.delete<void>(this.u(p, `/${seg(id)}`)); }
  rotateSecret(p: string, id: string) { return this.http.post<{ webhookSecret: string }>(this.u(p, `/${seg(id)}/webhook-secret`), {}); }
  preview(p: string, def: AlertDefinition) { return this.http.post<AlertPreview>(this.u(p, '/preview'), def); }
  test(p: string, body: AlertTestBody) { return this.http.post<AlertTestResult>(this.u(p, '/test'), body); }
}
