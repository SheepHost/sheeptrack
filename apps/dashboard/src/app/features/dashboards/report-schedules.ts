import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { AnalyticsApi, ReportCandidate, ReportFrequency, ReportSchedule } from '../../core/api-analytics';
import { Auth } from '../../core/auth';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, Option, Select, Skeleton, Toasts } from '../../ui';
import { errorMessage } from '../analytics-shared/analysis';
import { Entitlements } from '../organization/entitlements';
import { PremiumGate } from '../organization/premium-gate';

/** Reasons the server stores when a send did not happen (`last_error`); anything else reads as a plain failure. */
export const reportErrorKey = (code: string): string =>
  ['send_failed', 'module_required', 'missed', 'no_recipients', 'dashboard_empty'].includes(code) ? 'reports.err.' + code : 'reports.err.failed';

const hhmm = (h: number) => `${String(h).padStart(2, '0')}:00`;
const browserZone = (): string => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } };

/** The time zones the browser knows, with the browser's own and UTC always present. */
export function zoneList(own = browserZone()): string[] {
  const known = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  const rank = (z: string) => (z === own ? 0 : 1);
  return [...new Set([own, 'UTC', ...known])].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * "Schedule by e-mail" on a dashboard (`scheduled_reports` module): the schedules already set up (always visible and deletable, even when the module
 * is off) and, when the module is on, the form to add one and to send oneself a test. Recipients are members of the organization, never free addresses.
 */
@Component({
  selector: 'st-report-schedules',
  imports: [Badge, Button, ConfirmSheet, PremiumGate, Select, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack" [attr.aria-label]="t('reports.title')">
      <div>
        <h2>{{ t('reports.title') }}</h2>
        <p class="muted small">{{ t('reports.hint') }}</p>
      </div>

      @if (failed()) {
        <p class="err" role="alert">{{ t('reports.loadFailed') }} <button st-button variant="ghost" type="button" (click)="load()">{{ t('ana.retry') }}</button></p>
      } @else {
        <st-skeleton [loading]="schedules() === null" [lines]="3">
          @if (schedules(); as list) {
            @if (list.length === 0) { <p class="muted" data-testid="reports-empty">{{ t('reports.empty') }}</p> }
            @else {
              @if (locked()) { <p class="warn small" role="status">{{ t('reports.moduleLost') }}</p> }
              <ul class="list" data-testid="reports-list">
                @for (s of list; track s.id) {
                  <li class="item">
                    <div class="what">
                      <strong>{{ when(s) }}</strong>
                      <span class="muted small">{{ t('reports.to', { names: names(s) }) }}</span>
                      <span class="row small">
                        @if (!s.enabled) { <st-badge>{{ t('reports.status.paused') }}</st-badge> }
                        @else if (s.lastError) { <st-badge tone="danger">{{ t('reports.status.error') }}</st-badge> }
                        @else { <st-badge tone="success">{{ t('reports.status.active') }}</st-badge> }
                        <span class="muted">{{ s.lastSentAt ? t('reports.lastSent', { date: i18n.date(s.lastSentAt) }) : t('reports.neverSent') }}</span>
                        @if (s.enabled && !locked()) { <span class="muted">{{ t('reports.next', { date: i18n.date(s.nextRunAt) }) }}</span> }
                      </span>
                      @if (s.lastError) { <span class="err small" data-testid="reports-error">{{ t(errorKey(s.lastError)) }}</span> }
                    </div>
                    <div class="row">
                      <button st-button type="button" [disabled]="!!busy() || (!s.enabled && locked())" (click)="toggle(s)">{{ s.enabled ? t('reports.pause') : t('reports.resume') }}</button>
                      <button st-button variant="danger" type="button" [disabled]="!!busy()" (click)="ask(s)">{{ t('reports.delete') }}</button>
                    </div>
                  </li>
                }
              </ul>
            }
          }
        </st-skeleton>

        <st-premium-gate module="scheduled_reports">
          <form class="stack" (submit)="save($event)" novalidate>
            <h3>{{ t('reports.new') }}</h3>
            <div class="grid">
              <st-select [label]="t('reports.frequency')" [options]="frequencies()" [value]="frequency()" (valueChange)="frequency.set($any($event))" />
              @if (frequency() === 'weekly') { <st-select [label]="t('reports.weekday')" [options]="weekdays()" [(value)]="weekday" /> }
              <st-select [label]="t('reports.hour')" [options]="hours" [(value)]="hour" />
              <st-select [label]="t('reports.timeZone')" [options]="zones" [(value)]="zone" />
            </div>
            <fieldset class="recipients">
              <legend>{{ t('reports.recipients') }}</legend>
              <p class="muted small">{{ t('reports.recipientsHint') }}</p>
              @for (c of candidates(); track c.userId) {
                <label class="row"><input type="checkbox" [checked]="picked().has(c.userId)" (change)="pick(c.userId, $any($event.target).checked)" /> {{ label(c) }}</label>
              }
            </fieldset>
            @if (formError()) { <p class="err" role="alert" data-testid="reports-form-error">{{ formError() }}</p> }
            @if (testNote()) { <p class="ok small" role="status" data-testid="reports-test-note">{{ testNote() }}</p> }
            <div class="row">
              <button st-button variant="primary" type="submit" [loading]="busy() === 'save'" [disabled]="!!busy()">{{ t('reports.save') }}</button>
              <button st-button type="button" [loading]="busy() === 'test'" [disabled]="!!busy()" (click)="test()">{{ t('reports.test') }}</button>
            </div>
          </form>
        </st-premium-gate>
      }
    </section>
    <st-confirm-sheet [(open)]="removing" [title]="t('reports.deleteTitle')" [message]="t('reports.deleteMsg')" [confirmLabel]="t('reports.delete')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `
    .card { max-width: 52rem; } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; }
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .item { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); flex-wrap: wrap; padding-bottom: var(--sp-3); border-bottom: 1px solid var(--border); }
    .item:last-child { border-bottom: 0; padding-bottom: 0; } .what { display: grid; gap: var(--sp-1); min-width: 0; flex: 1 1 18rem; overflow-wrap: anywhere; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--sp-3); }
    .recipients { border: 0; padding: 0; margin: 0; display: grid; gap: var(--sp-2); } .recipients legend { padding: 0; font-weight: 600; margin-bottom: var(--sp-1); }
    .warn { color: var(--warning-text, inherit); } .ok { color: var(--success-text, inherit); } .err { color: var(--danger-text); margin: 0; }
  `,
})
export class ReportSchedules {
  readonly projectId = input.required<string>();
  readonly dashboardId = input.required<string>();
  private readonly api = inject(AnalyticsApi);
  private readonly auth = inject(Auth);
  private readonly ent = inject(Entitlements);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;

  protected readonly schedules = signal<ReportSchedule[] | null>(null);
  protected readonly candidates = signal<ReportCandidate[]>([]);
  protected readonly failed = signal(false);
  protected readonly frequency = signal<ReportFrequency>('weekly');
  protected readonly weekday = signal('1');
  protected readonly hour = signal('8');
  protected readonly zone = signal(browserZone());
  protected readonly picked = signal<ReadonlySet<string>>(new Set());
  protected readonly formError = signal('');
  protected readonly testNote = signal('');
  /** One guard for every change (save, test, pause, delete): never two at once. */
  protected readonly busy = signal<'save' | 'test' | 'toggle' | 'remove' | null>(null);
  protected readonly removing = signal(false);
  private target: ReportSchedule | null = null;
  protected readonly errorKey = reportErrorKey;
  protected readonly locked = computed(() => this.ent.locked('scheduled_reports'));
  protected readonly zones: Option[] = zoneList().map((z) => ({ value: z, label: z }));
  protected readonly hours: Option[] = Array.from({ length: 24 }, (_, h) => ({ value: String(h), label: hhmm(h) }));
  protected readonly frequencies = computed<Option[]>(() => [{ value: 'weekly', label: this.t('reports.frequency.weekly') }, { value: 'monthly', label: this.t('reports.frequency.monthly') }]);
  protected readonly weekdays = computed<Option[]>(() => Array.from({ length: 7 }, (_, i) => ({ value: String(i + 1), label: this.dayName(i + 1) })));
  private gen = 0;

  constructor() {
    effect(() => {
      this.projectId(); this.dashboardId();
      // Another dashboard: the list, the picks and any message belonged to the previous one.
      untracked(() => { this.schedules.set(null); this.formError.set(''); this.testNote.set(''); this.removing.set(false); this.target = null; void this.load(); });
    });
  }

  /** Monday is 1 (the 1st of January 2024 was a Monday), read in UTC so that the local zone cannot shift the day. */
  private dayName(d: number): string {
    return new Date(Date.UTC(2024, 0, d)).toLocaleDateString(this.i18n.lang(), { weekday: 'long', timeZone: 'UTC' });
  }

  protected when(s: ReportSchedule): string {
    const time = hhmm(s.hour);
    return s.frequency === 'weekly' ? this.t('reports.when.weekly', { day: this.dayName(s.weekday ?? 1), time, zone: s.timeZone }) : this.t('reports.when.monthly', { time, zone: s.timeZone });
  }

  protected label(c: ReportCandidate): string {
    const me = c.userId === this.auth.user()?.id ? ` ${this.t('reports.you')}` : '';
    return (c.name ? `${c.name} (${c.email})` : c.email) + me;
  }

  protected names(s: ReportSchedule): string {
    return s.recipients.map((r) => (r.unsubscribed ? `${r.name || r.email} (${this.t('reports.unsubscribed')})` : r.name || r.email)).join(', ') || '-';
  }

  protected pick(id: string, on: boolean) {
    this.picked.update((p) => {
      const n = new Set(p);
      if (on) {
        n.add(id);
      } else {
        n.delete(id);
      }
      return n;
    });
  }

  async load(): Promise<void> {
    const gen = ++this.gen, p = this.projectId(), d = this.dashboardId();
    this.failed.set(false);
    try {
      const [list, people] = await Promise.all([firstValueFrom(this.api.reportSchedules(p, d)), firstValueFrom(this.api.reportCandidates(p, d))]);
      if (gen !== this.gen) return; // another dashboard is on screen since
      this.schedules.set(list); this.candidates.set(people);
      const me = this.auth.user()?.id;
      this.picked.set(new Set(me && people.some((c) => c.userId === me) ? [me] : []));
    } catch (e) {
      // Community build (no such routes): nothing to show, the gate explains why. Anything else is a failure with a retry.
      if (gen !== this.gen) return;
      if (e instanceof HttpErrorResponse && e.status === 404) { this.schedules.set([]); return; }
      this.failed.set(true);
    }
  }

  private current(p: string, d: string): boolean { return this.projectId() === p && this.dashboardId() === d; }
  private serverMessage(e: unknown): string { return errorMessage(e, this.t('reports.failed')); }

  protected async save(ev: Event): Promise<void> {
    ev.preventDefault();
    if (this.busy()) return;
    const p = this.projectId(), d = this.dashboardId();
    this.formError.set(''); this.testNote.set('');
    if (this.picked().size === 0) { this.formError.set(this.t('reports.pickOne')); return; }
    this.busy.set('save');
    try {
      const weekly = this.frequency() === 'weekly';
      const s = await firstValueFrom(this.api.createReportSchedule(p, d, { frequency: this.frequency(), ...(weekly ? { weekday: Number(this.weekday()) } : {}), hour: Number(this.hour()), timeZone: this.zone(), recipients: [...this.picked()] }));
      if (!this.current(p, d)) return;
      this.schedules.update((l) => [...(l ?? []), s]);
      this.toasts.show(this.t('reports.created'), 'success');
    } catch (e) { if (this.current(p, d)) this.formError.set(this.serverMessage(e)); } finally { this.busy.set(null); }
  }

  protected async test(): Promise<void> {
    if (this.busy()) return;
    const p = this.projectId(), d = this.dashboardId();
    this.formError.set(''); this.testNote.set('');
    this.busy.set('test');
    try {
      await firstValueFrom(this.api.testReport(p, d, { frequency: this.frequency(), timeZone: this.zone() }));
      if (this.current(p, d)) this.testNote.set(this.t('reports.testSent', { email: this.auth.user()?.email ?? '' }));
    } catch (e) {
      if (this.current(p, d)) this.formError.set(e instanceof HttpErrorResponse && e.status === 429 ? this.t('reports.testTooMany') : this.serverMessage(e));
    } finally { this.busy.set(null); }
  }

  protected async toggle(s: ReportSchedule): Promise<void> {
    if (this.busy()) return;
    const p = this.projectId(), d = this.dashboardId();
    this.busy.set('toggle');
    try {
      const x = await firstValueFrom(this.api.updateReportSchedule(p, d, s.id, { enabled: !s.enabled }));
      if (this.current(p, d)) this.schedules.update((l) => (l ?? []).map((y) => (y.id === x.id ? x : y)));
    } catch (e) { this.toasts.show(this.serverMessage(e), 'error'); } finally { this.busy.set(null); }
  }

  protected ask(s: ReportSchedule) { this.target = s; this.removing.set(true); }

  protected async remove(): Promise<void> {
    const s = this.target;
    if (!s || this.busy()) return;
    const p = this.projectId(), d = this.dashboardId();
    this.busy.set('remove');
    try {
      await firstValueFrom(this.api.deleteReportSchedule(p, d, s.id));
      if (this.current(p, d)) { this.schedules.update((l) => (l ?? []).filter((y) => y.id !== s.id)); this.toasts.show(this.t('reports.removed'), 'success'); }
    } catch (e) {
      // Already gone (deleted from another tab): the list is simply out of date.
      if (e instanceof HttpErrorResponse && e.status === 404) { if (this.current(p, d)) this.schedules.update((l) => (l ?? []).filter((y) => y.id !== s.id)); }
      else this.toasts.show(this.serverMessage(e), 'error');
    } finally { this.busy.set(null); this.target = null; }
  }
}
