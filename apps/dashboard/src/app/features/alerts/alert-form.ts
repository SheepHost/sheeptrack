import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, Injector, afterNextRender, computed, effect, inject, input, model, output, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { focusFirstError } from '../../core/forms';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Option, Select, Sheet, Toasts, Toggle } from '../../ui';
import { EventInput } from '../analytics-shared/parts';
import { roleNotice } from '../analytics-shared/personal-data';
import { Workspace } from '../../core/workspace';
import { ALERT_CONDITIONS, ALERT_METRICS, ALERT_WINDOWS, AlertChannel, AlertPreview, AlertRecipient, AlertRule, AlertSaved, AlertsApi } from './alerts.api';
import {
  AlertDraft, DraftErrors, FunnelOption, bodyOf, definitionOf, draftOf, emptyDraft, funnelSummary, isPercentCondition, reasonKey, saveError,
} from './alerts.logic';

const PREVIEW_DEBOUNCE_MS = 600;

/** The label of the threshold field: a percentage for "drop / rise", a rate for a funnel, a plain number otherwise. */
function thresholdLabelKey(metric: AlertDraft['metric'], condition: AlertDraft['condition']): string {
  if (isPercentCondition(condition)) return 'alerts.form.thresholdPct';
  return metric === 'funnel_conversion' ? 'alerts.form.thresholdRate' : 'alerts.form.threshold';
}

/** The message shown under the live value when it could not be read. */
function previewErrorKey(e: unknown): string {
  const status = e instanceof HttpErrorResponse ? e.status : 0;
  if (status === 402) return 'alerts.err.module_required';
  if (status === 429 || status === 503) return 'alerts.err.busy';
  if (status === 400) return 'alerts.err.invalid_rule';
  return 'alerts.preview.error';
}
type TestState = { busy: true } | { busy: false; ok: boolean; key?: string; params?: Record<string, string> } | null;

/** Create or edit an alert: what to watch, when to trigger, who to tell, with the value it has right now and a test button per channel. */
@Component({
  selector: 'st-alert-form',
  imports: [Badge, Button, EventInput, Input, Select, Sheet, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-sheet [(open)]="open" [title]="rule() ? t('alerts.form.editTitle') : t('alerts.form.newTitle')">
      <form class="form" (submit)="save($event)" novalidate>
        <st-input [label]="t('alerts.form.name')" [placeholder]="t('alerts.form.namePlaceholder')" [value]="d().name" (valueChange)="patch({ name: $event })" [error]="err().name ? t(err().name!) : ''" />

        <fieldset class="group">
          <legend>{{ t('alerts.form.watch') }}</legend>
          <st-select [label]="t('alerts.form.metric')" [options]="metricOptions()" [value]="d().metric" (valueChange)="patch({ metric: $any($event) })" />
          @switch (d().metric) {
            @case ('event_count') {
              <st-event-input [label]="t('alerts.form.eventName')" [value]="d().eventName" (valueChange)="patch({ eventName: $event })" />
              @if (err().eventName) { <p class="err small" role="alert">{{ t(err().eventName!) }}</p> }
            }
            @case ('pageviews') {
              @if (personal()) {
                <st-input [label]="t('alerts.form.urlContains')" placeholder="/pricing" [value]="d().urlContains" (valueChange)="patch({ urlContains: $event })" />
                <p class="muted small">{{ t('alerts.form.urlHint') }}</p>
              } @else {
                <p class="muted small" role="status" data-testid="url-denied">{{ urlDenied() }}</p>
              }
            }
            @case ('funnel_conversion') {
              @if (usableFunnels().length || d().funnel) {
                <st-select [label]="t('alerts.form.funnel')" [options]="funnelOptions()" [value]="d().funnelKey || (d().funnel ? KEPT : '')" (valueChange)="pickFunnel($event)" />
                @if (d().funnel) { <p class="muted small" data-testid="funnel-steps">{{ funnelSummary(d().funnel) }}</p> }
                <p class="muted small">{{ t('alerts.form.funnelHint') }}</p>
              } @else {
                <p class="muted small" data-testid="no-funnel">{{ t('alerts.form.funnelNone') }}</p>
              }
              @if (err().funnel) { <p class="err small" role="alert">{{ t(err().funnel!) }}</p> }
            }
          }
          <st-select [label]="t('alerts.form.environment')" [options]="envOptions()" [value]="d().environment" (valueChange)="patch({ environment: $any($event) })" />
        </fieldset>

        <fieldset class="group">
          <legend>{{ t('alerts.form.when') }}</legend>
          <div class="row">
            <st-select [label]="t('alerts.form.condition')" [options]="conditionOptions()" [value]="d().condition" (valueChange)="patch({ condition: $any($event) })" />
            <st-input [label]="thresholdLabel()" inputmode="decimal" [value]="d().threshold" (valueChange)="patch({ threshold: $event })" [error]="err().threshold ? t(err().threshold!) : ''" />
          </div>
          <st-select [label]="t('alerts.form.window')" [options]="windowOptions()" [value]="d().window" (valueChange)="patch({ window: $any($event) })" />
          <p class="muted small">{{ t(isPct() ? 'alerts.form.windowHintPct' : 'alerts.form.windowHint') }}</p>
        </fieldset>

        <section class="preview" role="status" aria-live="polite" data-testid="alert-preview">
          <h3>{{ t('alerts.preview.title') }}</h3>
          @if (!definition()) { <p class="muted small">{{ t('alerts.preview.incomplete') }}</p> }
          @else if (previewState() === 'loading' && !preview()) { <p class="muted small">{{ t('alerts.preview.loading') }}</p> }
          @else if (previewState() === 'error') { <p class="err small">{{ t(previewError()) }}</p> }
          @else if (preview(); as p) {
            <p class="value"><strong>{{ shown(p.value) }}</strong> <span class="muted small">{{ t('alerts.preview.over', { window: t('alerts.window.' + d().window) }) }}</span></p>
            @if (pct()) {
              <p class="small muted">{{ p.previous === null ? '' : t('alerts.preview.previous', { value: shown(p.previous) }) }}@if (p.changePct !== null) { · {{ changeText(p.changePct) }} }</p>
            }
            @if (p.wouldFire === true) { <p class="small"><st-badge tone="danger">{{ t('alerts.preview.wouldFire') }}</st-badge></p> }
            @else if (p.wouldFire === false) { <p class="small"><st-badge tone="success">{{ t('alerts.preview.wouldNot') }}</st-badge></p> }
            @else { <p class="small muted">{{ t(p.value === null ? 'alerts.preview.noData' : 'alerts.preview.noBaseline') }}</p> }
          }
        </section>

        <fieldset class="group">
          <legend>{{ t('alerts.form.channels') }}</legend>
          @if (err().channels) { <p class="err small" role="alert">{{ t(err().channels!) }}</p> }

          <div class="chan">
            <div class="chan-head"><strong>{{ t('alerts.channel.email') }}</strong>
              <button st-button size="sm" type="button" [loading]="test().email?.busy === true" [disabled]="!d().emailUserIds.length" (click)="sendTest('email')">{{ t('alerts.test') }}</button></div>
            <p class="muted small">{{ t('alerts.form.emailHint') }}</p>
            <div class="people" role="group" [attr.aria-label]="t('alerts.channel.email')">
              @for (r of recipients(); track r.userId) {
                <label class="person"><input type="checkbox" [checked]="d().emailUserIds.includes(r.userId)" (change)="toggleRecipient(r.userId, $any($event.target).checked)" /> <span>{{ r.name || r.email }} @if (r.name) { <span class="muted small">{{ r.email }}</span> }</span></label>
              }
            </div>
            @if (test().email; as r) { <p class="small" [class.err]="r.busy === false && !r.ok" [class.ok]="r.busy === false && r.ok" role="status">{{ testText(r) }}</p> }
          </div>

          <div class="chan">
            <div class="chan-head"><strong>{{ t('alerts.channel.slack') }}</strong>
              <button st-button size="sm" type="button" [loading]="test().slack?.busy === true" [disabled]="!canTest('slack')" (click)="sendTest('slack')">{{ t('alerts.test') }}</button></div>
            @if (rule()?.slack && !d().removeSlack && !d().slackUrl) {
              <p class="small">{{ t('alerts.form.saved', { host: rule()!.slack!.host ?? '' }) }} <button st-button variant="ghost" size="sm" type="button" (click)="patch({ removeSlack: true })">{{ t('alerts.form.remove') }}</button></p>
            }
            <st-input [label]="t('alerts.form.slackUrl')" type="url" placeholder="https://hooks.slack.com/services/..." [value]="d().slackUrl" (valueChange)="patch({ slackUrl: $event, removeSlack: false })" [error]="err().slackUrl ? t(err().slackUrl!) : ''" />
            <p class="muted small">{{ t('alerts.form.slackHint') }}</p>
            @if (test().slack; as r) { <p class="small" [class.err]="r.busy === false && !r.ok" [class.ok]="r.busy === false && r.ok" role="status">{{ testText(r) }}</p> }
          </div>

          <div class="chan">
            <div class="chan-head"><strong>{{ t('alerts.channel.webhook') }}</strong>
              <button st-button size="sm" type="button" [loading]="test().webhook?.busy === true" [disabled]="!canTest('webhook')" (click)="sendTest('webhook')">{{ t('alerts.test') }}</button></div>
            @if (rule()?.webhook && !d().removeWebhook && !d().webhookUrl) {
              <p class="small">{{ t('alerts.form.saved', { host: rule()!.webhook!.host ?? '' }) }} <button st-button variant="ghost" size="sm" type="button" (click)="patch({ removeWebhook: true })">{{ t('alerts.form.remove') }}</button></p>
            }
            <st-input [label]="t('alerts.form.webhookUrl')" type="url" placeholder="https://example.com/sheeptrack" [value]="d().webhookUrl" (valueChange)="patch({ webhookUrl: $event, removeWebhook: false })" [error]="err().webhookUrl ? t(err().webhookUrl!) : ''" />
            <p class="muted small">{{ t('alerts.form.webhookHint') }}</p>
            @if (test().webhook; as r) { <p class="small" [class.err]="r.busy === false && !r.ok" [class.ok]="r.busy === false && r.ok" role="status">{{ testText(r) }}</p> }
          </div>
        </fieldset>

        <label class="switch"><st-toggle [label]="t('alerts.form.enabled')" [(checked)]="enabled" /> <span>{{ t('alerts.form.enabled') }}</span></label>
        @if (formError()) { <p class="err" role="alert">{{ formError() }}</p> }
        <button type="submit" hidden></button>
      </form>
      <ng-container sheet-actions>
        <button st-button variant="ghost" type="button" (click)="open.set(false)">{{ t('common.cancel') }}</button>
        <button st-button variant="primary" type="button" [loading]="busy()" (click)="save()">{{ t('alerts.form.save') }}</button>
      </ng-container>
    </st-sheet>
  `,
  styles: `
    .form { display: grid; gap: var(--sp-4); }
    .group { display: grid; gap: var(--sp-3); border: 0; padding: 0; margin: 0; min-width: 0; }
    legend { font-weight: 650; font-size: var(--fs-15, 15px); margin-bottom: var(--sp-2); padding: 0; }
    .row { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr)); gap: var(--sp-3); align-items: start; }
    .preview { display: grid; gap: var(--sp-1); padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); }
    .preview h3 { font-size: var(--fs-13); letter-spacing: var(--track-13); font-weight: 650; color: var(--text-2); }
    .preview p { margin: 0; } .value { display: flex; gap: var(--sp-2); align-items: baseline; flex-wrap: wrap; } .value strong { font-size: var(--fs-22); font-variant-numeric: tabular-nums; }
    .chan { display: grid; gap: var(--sp-2); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--border); border-radius: var(--r-control); }
    .chan-head { display: flex; justify-content: space-between; align-items: center; gap: var(--sp-3); }
    .people { display: grid; gap: var(--sp-1); max-height: 11rem; overflow: auto; }
    .person { display: flex; gap: var(--sp-2); align-items: center; min-height: var(--hit); cursor: pointer; }
    .person input { width: 18px; height: 18px; accent-color: var(--primary); }
    .switch { display: flex; gap: var(--sp-3); align-items: center; cursor: pointer; }
    .err { color: var(--danger-text); margin: 0; } .ok { margin: 0; }
  `,
})
export class AlertForm {
  readonly open = model(false);
  readonly rule = input<AlertRule | null>(null);
  readonly projectId = input.required<string>();
  readonly recipients = input<AlertRecipient[]>([]);
  readonly funnels = input<FunnelOption[]>([]);
  readonly saved = output<AlertSaved>();

  private readonly api = inject(AlertsApi);
  private readonly toasts = inject(Toasts);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly funnelSummary = funnelSummary;
  private readonly ws = inject(Workspace);
  /** A custom role without view_personal_data: no URL filter, no funnel whose steps filter on properties (the server refuses both). */
  protected readonly personal = computed(() => this.ws.can('view_personal_data'));
  protected readonly urlDenied = computed(() => roleNotice(this.ws, this.t, 'ana.personalData.notice'));
  protected readonly usableFunnels = computed(() => (this.personal() ? this.funnels() : this.funnels().filter((f) => !f.funnel.steps.some((s) => s.properties?.length))));
  protected readonly KEPT = '__kept';

  protected readonly d = signal<AlertDraft>(emptyDraft());
  protected readonly err = signal<DraftErrors>({});
  protected readonly formError = signal('');
  protected readonly busy = signal(false);
  protected readonly test = signal<Partial<Record<AlertChannel, TestState>>>({});
  protected readonly preview = signal<AlertPreview | null>(null);
  protected readonly previewState = signal<'idle' | 'loading' | 'ok' | 'error'>('idle');
  protected readonly previewError = signal('alerts.preview.error');
  protected readonly definition = computed(() => definitionOf(this.d()));
  protected readonly pct = computed(() => isPercentCondition(this.d().condition));
  protected readonly isPct = this.pct;
  protected readonly enabled = signal(true);

  protected readonly metricOptions = computed<Option[]>(() => ALERT_METRICS.map((m) => ({ value: m, label: this.t('alerts.metric.' + m) })));
  protected readonly conditionOptions = computed<Option[]>(() => ALERT_CONDITIONS.map((c) => ({ value: c, label: this.t('alerts.condition.' + c) })));
  protected readonly windowOptions = computed<Option[]>(() => ALERT_WINDOWS.map((w) => ({ value: w, label: this.t('alerts.windowOpt.' + w) })));
  protected readonly envOptions = computed<Option[]>(() => ['prod', 'dev', 'both'].map((e) => ({ value: e, label: this.t('alerts.env.' + e) })));
  protected readonly funnelOptions = computed<Option[]>(() => [
    ...(this.d().funnel && !this.d().funnelKey ? [{ value: this.KEPT, label: this.t('alerts.form.funnelKept') }] : [{ value: '', label: this.t('alerts.form.funnelPick') }]),
    ...this.usableFunnels().map((f) => ({ value: f.key, label: f.label })),
  ]);
  protected readonly thresholdLabel = computed(() => {
    const d = this.d();
    return this.t(thresholdLabelKey(d.metric, d.condition));
  });

  private timer: ReturnType<typeof setTimeout> | undefined;
  private run = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.timer));
    // Each time the sheet opens it starts from the alert being edited (or a blank one), never from what was typed before.
    effect(() => {
      if (!this.open()) return;
      const r = this.rule();
      untracked(() => {
        const draft = r ? draftOf(r) : emptyDraft();
        this.d.set(draft); this.enabled.set(draft.enabled); this.err.set({}); this.formError.set(''); this.test.set({}); this.preview.set(null); this.previewState.set('idle'); this.busy.set(false);
      });
    });
    // The live value: the same reading the scheduled check does, refreshed (debounced) as the definition changes.
    effect(() => {
      const def = this.open() ? this.definition() : null;
      const project = this.projectId();
      untracked(() => this.schedulePreview(project, def));
    });
  }

  protected patch(p: Partial<AlertDraft>): void { this.d.update((d) => ({ ...d, ...p })); this.err.set({}); }

  protected pickFunnel(key: string): void {
    if (key === this.KEPT) return;
    const f = this.funnels().find((x) => x.key === key);
    this.patch({ funnelKey: key, funnel: f ? f.funnel : null });
  }

  protected toggleRecipient(id: string, on: boolean): void {
    this.patch({ emailUserIds: on ? [...new Set([...this.d().emailUserIds, id])] : this.d().emailUserIds.filter((x) => x !== id) });
  }

  private schedulePreview(project: string, def: ReturnType<typeof definitionOf>): void {
    clearTimeout(this.timer);
    const n = ++this.run;
    if (!def) { this.preview.set(null); this.previewState.set('idle'); return; }
    this.previewState.set('loading');
    this.timer = setTimeout(async () => {
      try {
        const p = await firstValueFrom(this.api.preview(project, def));
        if (n !== this.run) return;
        this.preview.set(p); this.previewState.set('ok');
      } catch (e) {
        if (n !== this.run) return;
        this.preview.set(null); this.previewState.set('error');
        this.previewError.set(previewErrorKey(e));
      }
    }, PREVIEW_DEBOUNCE_MS);
  }

  protected shown(v: number | null): string {
    if (v === null) return '-';
    return this.d().metric === 'funnel_conversion' ? `${this.i18n.number(v, 1)}${this.i18n.pctSign()}` : this.i18n.number(v);
  }
  protected changeText(p: number): string { return `${p > 0 ? '+' : ''}${this.i18n.number(p, 1)}${this.i18n.pctSign()}`; }

  // ---------- tests ----------

  protected canTest(c: 'slack' | 'webhook'): boolean {
    const d = this.d(), r = this.rule();
    return c === 'slack' ? !!d.slackUrl.trim() || (!!r?.slack && !d.removeSlack) : !!d.webhookUrl.trim() || (!!r?.webhook && !d.removeWebhook);
  }

  protected testText(r: Exclude<TestState, null>): string {
    if (r.busy) return '';
    return r.ok ? this.t('alerts.test.ok') : this.t('alerts.test.fail', { reason: this.t(r.key ?? 'alerts.err.failed', r.params) });
  }

  protected async sendTest(channel: AlertChannel): Promise<void> {
    const d = this.d(), r = this.rule();
    if (this.test()[channel]?.busy) return;
    this.test.update((s) => ({ ...s, [channel]: { busy: true } }));
    const body = {
      channel, name: d.name.trim() || undefined, ...(r ? { alertId: r.id } : {}),
      ...(channel === 'email' ? { emailUserIds: d.emailUserIds } : {}),
      ...(channel === 'slack' && d.slackUrl.trim() ? { slackUrl: d.slackUrl.trim() } : {}),
      ...(channel === 'webhook' && d.webhookUrl.trim() ? { webhookUrl: d.webhookUrl.trim() } : {}),
    };
    let state: TestState;
    try {
      const res = await firstValueFrom(this.api.test(this.projectId(), body));
      state = res.ok ? { busy: false, ok: true } : { busy: false, ok: false, ...reasonKey(res.code) };
    } catch (e) {
      state = { busy: false, ok: false, ...reasonKey(e instanceof HttpErrorResponse && e.status === 402 ? 'module_required' : null) };
    }
    this.test.update((s) => ({ ...s, [channel]: state }));
  }

  // ---------- saving ----------

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  /** The sheet is taller than the screen and its Save button is always in view: the first error is brought into view, or the click seems to do nothing. */
  private showError(): void {
    afterNextRender(() => {
      const recipient = Object.keys(this.err()).join() === 'channels' ? this.host.querySelector<HTMLElement>('.people input') : null; // no channel: the message has no field of its own, the choice starts here
      if (!recipient) return focusFirstError(this.host);
      recipient.scrollIntoView?.({ block: 'center' });
      recipient.focus({ preventScroll: true });
    }, { injector: this.injector });
  }

  protected async save(e?: Event): Promise<void> {
    e?.preventDefault();
    if (this.busy()) return;
    const draft = { ...this.d(), enabled: this.enabled() };
    const r = this.rule();
    const checked = bodyOf(draft, r);
    if (checked.errors) { this.err.set(checked.errors); this.formError.set(''); this.showError(); return; }
    this.busy.set(true); this.formError.set(''); this.err.set({});
    const project = this.projectId();
    try {
      const saved = await firstValueFrom(r ? this.api.update(project, r.id, checked.body) : this.api.create(project, checked.body));
      this.toasts.show(this.t('alerts.saved'), 'success');
      this.open.set(false);
      this.saved.emit(saved);
    } catch (error) {
      const s = saveError(error);
      if (s.field) this.err.set({ [s.field]: s.key }); else this.formError.set(this.t(s.key));
      this.showError();
    } finally { this.busy.set(false); }
  }
}
