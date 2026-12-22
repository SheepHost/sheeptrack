import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, ConfirmSheet, EmptyState, IconButton, Sheet, Skeleton, Toasts, Toggle } from '../../ui';
import { ProjectGate } from '../observe/project-gate';
import { Entitlements } from '../organization/entitlements';
import { PremiumGate } from '../organization/premium-gate';
import { AlertForm } from './alert-form';
import { AlertChannel, AlertRecipient, AlertRule, AlertSaved, AlertsApi } from './alerts.api';
import { FunnelOption, RuleStatus, funnelOptions, reasonKey, statusOf } from './alerts.logic';

/** The list is read again every minute while the page is open: the scheduler looks at each alert every few minutes. */
const REFRESH_MS = 60_000;
const CHANNEL_ORDER: AlertChannel[] = ['email', 'slack', 'webhook'];

/** Project > Alerts: what is watched, whether it is firing, where the notices go and whether they got there (`alerts` module). */
@Component({
  selector: 'st-alerts-page',
  imports: [AlertForm, Badge, Button, ConfirmSheet, EmptyState, IconButton, PremiumGate, ProjectGate, Sheet, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-project-gate><div class="page">
      <div class="page-head">
        <h1>{{ t('nav.alerts') }}</h1>
        @if (ws.canWrite() && !locked() && rules()?.length) { <button st-button variant="primary" type="button" (click)="openNew()">{{ t('alerts.new') }}</button> }
      </div>

      @if (locked()) {
        <st-premium-gate module="alerts" />
        @if (rules()?.length) { <p class="muted small" role="status" data-testid="alerts-lapsed">{{ t('alerts.moduleLost') }}</p> }
      }

      @if (forbidden()) { <p class="muted" role="status" data-testid="alerts-forbidden">{{ t('alerts.forbidden') }}</p> }
      @else if (failed()) {
        <div class="errbox" role="alert"><p>{{ t('ana.error') }}</p><button st-button type="button" (click)="reload()">{{ t('ana.retry') }}</button></div>
      } @else {
        <st-skeleton [loading]="rules() === null" [lines]="4">
          @if (rules(); as list) {
            @if (!list.length) {
              @if (!locked()) {
                <st-empty-state [title]="t('alerts.none')" [description]="t('alerts.noneText')">
                  @if (ws.canWrite()) { <button st-button variant="primary" type="button" (click)="openNew()">{{ t('alerts.new') }}</button> }
                </st-empty-state>
              }
            } @else {
              <ul class="rules" [attr.aria-label]="t('nav.alerts')">
                @for (r of list; track r.id) {
                  <li class="rule" [class.firing]="status(r) === 'firing'" [class.paused]="status(r) === 'paused'" data-testid="alert-rule">
                    <div class="top">
                      <h2>{{ r.name }}</h2>
                      <st-badge [tone]="tone(status(r))" data-testid="alert-state">{{ t('alerts.state.' + status(r)) }}</st-badge>
                    </div>
                    <p class="sentence">{{ sentence(r) }}</p>
                    <p class="muted small" data-testid="alert-value">{{ valueLine(r) }}</p>
                    @if (r.lastEvalError) { <p class="small warn" role="status">{{ t('alerts.checkFailed', { reason: t(reason(r.lastEvalError).key, reason(r.lastEvalError).params) }) }}</p> }
                    <ul class="chans" [attr.aria-label]="t('alerts.form.channels')">
                      @for (c of channels(r); track c.channel) {
                        <li data-testid="alert-channel">
                          <span class="cname">{{ c.name }}</span>
                          @if (c.error) { <st-badge tone="danger">{{ t('alerts.delivery.failed') }}</st-badge> <span class="small err">{{ c.error }}</span> }
                          @if (c.sent) { <span class="small muted">{{ c.sent }}</span> }
                        </li>
                      }
                    </ul>
                    @if (r.pendingDelivery) { <p class="small muted">{{ t('alerts.delivery.retrying') }}</p> }
                    <div class="actions">
                      @if (ws.canWrite()) {
                        <label class="switch"><st-toggle [label]="t('alerts.toggle', { name: r.name })" [checked]="r.enabled" [disabled]="locked() || busyId() === r.id" (checkedChange)="setEnabled(r, $event)" /> <span class="small">{{ t(r.enabled ? 'alerts.on' : 'alerts.off') }}</span></label>
                        <span class="grow"></span>
                        @if (r.webhook && !locked()) { <button st-button variant="ghost" size="sm" type="button" (click)="rotating.set(r)">{{ t('alerts.rotate') }}</button> }
                        <st-icon-button icon="edit" [label]="t('alerts.edit') + ' · ' + r.name" [disabled]="locked()" (pressed)="openEdit(r)" />
                        <st-icon-button icon="delete" [label]="t('alerts.delete') + ' · ' + r.name" (pressed)="deleting.set(r)" />
                      }
                    </div>
                  </li>
                }
              </ul>
            }
          }
        </st-skeleton>
      }

      @if (project(); as p) {
        <st-alert-form [(open)]="formOpen" [rule]="editing()" [projectId]="p" [recipients]="recipients()" [funnels]="funnels()" (saved)="onSaved($event)" />
      }
      <st-confirm-sheet [open]="!!deleting()" (openChange)="$event || deleting.set(null)" [title]="t('alerts.delete')" [message]="t('alerts.deleteConfirm', { name: deleting()?.name ?? '' })" [confirmLabel]="t('alerts.delete')" [danger]="true" (confirmed)="remove()" />
      <st-confirm-sheet [open]="!!rotating()" (openChange)="$event || rotating.set(null)" [title]="t('alerts.rotate')" [message]="t('alerts.rotateConfirm', { name: rotating()?.name ?? '' })" [confirmLabel]="t('alerts.rotate')" (confirmed)="rotate()" />

      <st-sheet [open]="!!secret()" (openChange)="$event || secret.set(null)" [title]="t('alerts.secret.title')">
        <p>{{ t('alerts.secret.text') }}</p>
        <code class="secret" data-testid="webhook-secret">{{ secret() }}</code>
        <p class="muted small">{{ t('alerts.secret.sign') }}</p>
        <ng-container sheet-actions>
          <button st-button type="button" (click)="copySecret()">{{ t(copied() ? 'alerts.secret.copied' : 'alerts.secret.copy') }}</button>
          <button st-button variant="primary" type="button" (click)="secret.set(null)">{{ t('alerts.secret.done') }}</button>
        </ng-container>
      </st-sheet>
    </div></st-project-gate>
  `,
  styles: `
    .rules, .chans { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .rule { display: grid; gap: var(--sp-2); padding: var(--sp-4) var(--sp-5); background: var(--surface); border-radius: var(--r-card); border: 1px solid transparent; }
    .rule.firing { border-color: var(--danger); } .rule.paused { opacity: .75; }
    .top { display: flex; align-items: center; gap: var(--sp-3); flex-wrap: wrap; } .top h2 { font-size: var(--fs-17); line-height: var(--lh-17); letter-spacing: var(--track-17); font-weight: 650; }
    .sentence { margin: 0; } .rule p { margin: 0; }
    .chans { gap: var(--sp-1); } .chans li { display: flex; gap: var(--sp-2); align-items: center; flex-wrap: wrap; } .cname { font-weight: 600; font-size: var(--fs-13); }
    .actions { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; margin-top: var(--sp-1); } .grow { flex: 1; }
    .switch { display: inline-flex; gap: var(--sp-2); align-items: center; cursor: pointer; }
    .err { color: var(--danger-text); } .warn { color: var(--warning-text, inherit); }
    .errbox { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-4); flex-wrap: wrap; padding: var(--sp-4); border: 1px solid var(--danger); border-radius: var(--r-control); } .errbox p { margin: 0; }
    .secret { display: block; padding: var(--sp-3); background: var(--surface-2); border-radius: var(--r-control); font-family: var(--font-mono); word-break: break-all; user-select: all; }
  `,
})
export class AlertsPage {
  protected readonly ws = inject(Workspace);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AlertsApi);
  private readonly analytics = inject(AnalyticsApi);
  private readonly ent = inject(Entitlements);
  private readonly toasts = inject(Toasts);

  protected readonly project = computed(() => this.ws.project()?.id ?? null);
  protected readonly rules = signal<AlertRule[] | null>(null);
  protected readonly failed = signal(false);
  /** The role may not read alerts (viewer): said as such, retrying would not help. */
  protected readonly forbidden = signal(false);
  protected readonly recipients = signal<AlertRecipient[]>([]);
  protected readonly funnels = signal<FunnelOption[]>([]);
  protected readonly formOpen = signal(false);
  protected readonly editing = signal<AlertRule | null>(null);
  protected readonly deleting = signal<AlertRule | null>(null);
  protected readonly rotating = signal<AlertRule | null>(null);
  protected readonly secret = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly busyId = signal<string | null>(null);
  /** The organization lacks the module (the routes may not even exist: community build): the rules it still has can be read and deleted, nothing else. */
  protected readonly locked = computed(() => this.ent.locked('alerts'));

  private timer: ReturnType<typeof setInterval> | undefined;
  private loadedFor: string | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearInterval(this.timer));
    effect(() => {
      const p = this.project();
      untracked(() => {
        clearInterval(this.timer);
        this.rules.set(null); this.failed.set(false); this.forbidden.set(false); this.loadedFor = p;
        this.formOpen.set(false); this.deleting.set(null); this.rotating.set(null); this.secret.set(null);
        if (!p) return;
        void this.load(p);
        this.timer = setInterval(() => void this.load(p, true), REFRESH_MS);
      });
    });
  }

  protected reload(): void { const p = this.project(); if (p) { this.failed.set(false); this.rules.set(null); void this.load(p); } }

  private async load(p: string, quiet = false): Promise<void> {
    try {
      const list = await firstValueFrom(this.api.list(p));
      if (this.loadedFor === p) this.rules.set(list);
    } catch (e) {
      if (this.loadedFor !== p) return;
      // Community build: the routes do not exist. The page then only explains the module (the entitlements lock it) and has nothing to list.
      if (e instanceof HttpErrorResponse && e.status === 404) this.rules.set([]);
      else if (e instanceof HttpErrorResponse && e.status === 403) { this.forbidden.set(true); clearInterval(this.timer); }
      else if (!quiet) this.failed.set(true);
    }
  }

  // ---------- presentation ----------

  protected readonly status = statusOf;
  protected readonly reason = reasonKey;
  protected tone(s: RuleStatus): 'danger' | 'success' | 'neutral' {
    if (s === 'firing') return 'danger';
    return s === 'ok' ? 'success' : 'neutral';
  }

  private value(r: AlertRule, v: number): string { return r.metric === 'funnel_conversion' ? `${this.i18n.number(v, 1)}${this.i18n.pctSign()}` : this.i18n.number(v); }

  protected sentence(r: AlertRule): string {
    const metric = this.metricSentence(r);
    const threshold = r.condition === 'above' || r.condition === 'below' ? this.value(r, r.threshold) : this.i18n.number(r.threshold);
    return `${metric} ${this.t('alerts.window.' + r.window)} · ${this.t('alerts.cond.' + r.condition, { t: threshold })}`;
  }

  private metricSentence(r: AlertRule): string {
    if (r.metric === 'event_count') return this.t('alerts.sentence.event_count', { event: r.eventName ?? '' });
    if (r.metric === 'pageviews' && r.urlContains) return this.t('alerts.sentence.pageviews_url', { url: r.urlContains });
    return this.t('alerts.sentence.' + r.metric);
  }

  protected valueLine(r: AlertRule): string {
    if (!r.enabled) return this.t('alerts.valuePaused');
    if (r.lastValue === null) return this.t(r.lastEvaluatedAt ? 'alerts.valueNone' : 'alerts.valueWaiting');
    const checked = r.lastEvaluatedAt ? ` · ${this.t('alerts.checked', { when: this.i18n.recent(r.lastEvaluatedAt) })}` : '';
    const prev = (r.condition === 'drop_pct' || r.condition === 'rise_pct') && r.lastPrevious !== null ? ` (${this.t('alerts.before', { value: this.value(r, r.lastPrevious) })})` : '';
    return `${this.t('alerts.now', { value: this.value(r, r.lastValue) })}${prev}${checked}`;
  }

  protected channels(r: AlertRule): { channel: AlertChannel; name: string; sent: string; error: string }[] {
    return CHANNEL_ORDER.filter((c) => r.delivery[c]).map((c) => {
      const s = r.delivery[c]!;
      const k = s.lastError ? reasonKey(s.lastError) : null;
      return { channel: c, name: this.channelName(r, c), error: k ? this.t(k.key, k.params) : '', sent: this.sentText(s) };
    });
  }

  /** "E-mail · 3 people", or "Slack · hooks.slack.com". */
  private channelName(r: AlertRule, c: AlertChannel): string {
    const label = this.t('alerts.channel.' + c);
    if (c === 'email') {
      const n = r.emailUserIds.length;
      return `${label} · ${n === 1 ? this.t('alerts.people.one') : this.t('alerts.people', { n })}`;
    }
    const target = c === 'slack' ? r.slack : r.webhook;
    return `${label} · ${target?.host ?? ''}`;
  }

  /** When the channel last delivered, nothing when its last try failed, "never" when it was not tried. */
  private sentText(s: { lastSentAt?: string | null; lastError?: string | null }): string {
    if (s.lastSentAt) return this.t('alerts.delivery.sent', { when: this.i18n.recent(s.lastSentAt) });
    return s.lastError ? '' : this.t('alerts.delivery.never');
  }

  // ---------- actions ----------

  protected openNew(): void { this.editing.set(null); void this.prepare(); this.formOpen.set(true); }
  protected openEdit(r: AlertRule): void { this.editing.set(r); void this.prepare(); this.formOpen.set(true); }

  /** The people an e-mail can go to and the funnels saved in the dashboards: read when the form opens, a failure leaves those lists empty. */
  private async prepare(): Promise<void> {
    const p = this.project();
    if (!p) return;
    const [people, dashboards] = await Promise.all([
      firstValueFrom(this.api.recipients(p)).catch(() => null),
      firstValueFrom(this.analytics.dashboards(p)).catch(() => null),
    ]);
    if (this.project() !== p) return;
    if (people) this.recipients.set(people);
    if (dashboards) this.funnels.set(funnelOptions(dashboards));
  }

  protected onSaved(saved: AlertSaved): void {
    const { webhookSecret, ...rule } = saved;
    this.rules.update((l) => {
      const list = l ?? [];
      return list.some((r) => r.id === rule.id) ? list.map((r) => (r.id === rule.id ? rule : r)) : [...list, rule];
    });
    if (webhookSecret) { this.copied.set(false); this.secret.set(webhookSecret); }
  }

  protected async setEnabled(r: AlertRule, enabled: boolean): Promise<void> {
    const p = this.project();
    if (!p || this.busyId()) return;
    this.busyId.set(r.id);
    this.rules.update((l) => l?.map((x) => (x.id === r.id ? { ...x, enabled } : x)) ?? l);
    try {
      const saved = await firstValueFrom(this.api.update(p, r.id, { enabled }));
      this.onSaved(saved);
    } catch {
      this.rules.update((l) => l?.map((x) => (x.id === r.id ? { ...x, enabled: r.enabled } : x)) ?? l);
      this.toasts.show(this.t('alerts.saveFailed'), 'error');
    } finally { this.busyId.set(null); }
  }

  protected async remove(): Promise<void> {
    const r = this.deleting(), p = this.project();
    if (!r || !p) return;
    this.deleting.set(null);
    try {
      await firstValueFrom(this.api.remove(p, r.id));
      this.rules.update((l) => l?.filter((x) => x.id !== r.id) ?? l);
      this.toasts.show(this.t('alerts.deleted'), 'success');
    } catch (e) {
      // Already gone (another tab, another person): the list is stale, not the delete.
      if (e instanceof HttpErrorResponse && e.status === 404) this.rules.update((l) => l?.filter((x) => x.id !== r.id) ?? l);
      else this.toasts.show(this.t('alerts.deleteFailed'), 'error');
    }
  }

  protected async rotate(): Promise<void> {
    const r = this.rotating(), p = this.project();
    if (!r || !p) return;
    this.rotating.set(null);
    try {
      const { webhookSecret } = await firstValueFrom(this.api.rotateSecret(p, r.id));
      this.copied.set(false); this.secret.set(webhookSecret);
    } catch { this.toasts.show(this.t('alerts.saveFailed'), 'error'); }
  }

  protected async copySecret(): Promise<void> {
    const s = this.secret();
    if (!s) return;
    try { await navigator.clipboard.writeText(s); this.copied.set(true); } catch { this.toasts.show(this.t('alerts.secret.copyFailed'), 'error'); }
  }
}
