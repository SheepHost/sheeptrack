import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, EmptyState, Input, Skeleton, Toasts, Toggle } from '../../ui';
import { OrganizationApi, S3ExportInput, S3ExportView } from './organization.api';
import { PremiumGate } from './premium-gate';

const POLL_MS = 2000;
/** A run started by hand is followed for at most this many polls (a day of events can take minutes). */
const MAX_POLLS = 150;

/** Maps a refused save to a message key: a field the server rejected, a missing module, or anything else. */
export const s3SaveErrorKey = (e: unknown): string => {
  if (e instanceof HttpErrorResponse) {
    if (e.status === 402) return 'org.s3.locked';
    if (e.status === 400 && e.error?.reason === 'credentials_required') return 'org.s3.invalid.credentialsRequired';
    if (e.status === 400 && e.error?.reason === 'invalid') return ['endpoint', 'region', 'bucket', 'prefix', 'accessKeyId', 'secretAccessKey'].includes(e.error?.field) ? 'org.s3.invalid.' + e.error.field : 'org.s3.saveFailed';
  }
  return 'org.s3.saveFailed';
};

/** Message key of a failed connection test or export run (reason codes of the server). */
export const s3ReasonKey = (reason: string | null | undefined): string =>
  ['endpoint_rejected', 'unreachable', 'access_denied', 'invalid_credentials', 'no_such_bucket', 'module_required', 'invalid', 'credentials_required'].includes(reason ?? '') ? 'org.s3.reason.' + reason : 'org.s3.reason.failed';

/** Organization > Export: send the daily event files to the organization's own S3-compatible bucket (admins only, `s3_export` module). */
@Component({
  selector: 'st-organization-s3-export',
  imports: [Badge, Button, ConfirmSheet, EmptyState, Input, PremiumGate, Skeleton, Toggle],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <st-empty-state [title]="t('org.s3.loadFailed')" />
    } @else {
      <st-skeleton [loading]="!state()" [lines]="6">
        @if (state(); as s) {
          @if (!hasModule() && !s.configured) {
            <st-premium-gate module="s3_export" [missing]="true" />
          } @else {
            <section class="stack card">
              <h2>{{ t('org.s3.title') }}</h2>
              <p class="muted small">{{ t('org.s3.hint') }}</p>
              @if (!hasModule()) { <p class="warn small" role="status">{{ t('org.s3.moduleLost') }}</p> }
              <div class="row" data-testid="s3-status">
                @if (!s.configured) { <st-badge>{{ t('org.s3.notConfigured') }}</st-badge> }
                @else if (s.lastError) { <st-badge tone="danger">{{ t('org.s3.statusError') }}</st-badge> <span class="small">{{ t(reasonKey(s.lastError)) }}</span> }
                @else if (!s.enabled) { <st-badge>{{ t('org.s3.statusPaused') }}</st-badge> }
                @else if (s.running) { <st-badge tone="primary">{{ t('org.s3.statusRunning') }}</st-badge> }
                @else { <st-badge tone="success">{{ t('org.s3.statusActive') }}</st-badge> }
                @if (s.configured) {
                  <span class="muted small">{{ s.cursorDate ? t('org.s3.through', { date: day(s.cursorDate) }) : t('org.s3.since', { date: day(s.startDate) }) }}</span>
                  @if (s.lastSuccessAt) { <span class="muted small">{{ t('org.s3.lastSuccess', { date: i18n.date(s.lastSuccessAt) }) }}</span> }
                }
              </div>

              <form class="stack" (submit)="save($event)" novalidate>
                <st-input [label]="t('org.s3.endpoint')" type="url" placeholder="https://s3.example.com" [(value)]="endpoint" [error]="errors()['endpoint'] ?? ''" />
                <p class="muted small">{{ t('org.s3.endpointHint') }}</p>
                <div class="grid2">
                  <st-input [label]="t('org.s3.region')" [(value)]="region" [error]="errors()['region'] ?? ''" />
                  <st-input [label]="t('org.s3.bucket')" [(value)]="bucket" [error]="errors()['bucket'] ?? ''" />
                </div>
                <st-input [label]="t('org.s3.prefix')" placeholder="sheeptrack/" [(value)]="prefix" [error]="errors()['prefix'] ?? ''" />
                <div class="grid2">
                  <st-input [label]="s.configured && !destinationChanged(s) ? t('org.s3.keyIdReplace', { hint: s.accessKeyHint ?? '' }) : t('org.s3.keyId')" autocomplete="off" [(value)]="accessKeyId" [error]="errors()['accessKeyId'] ?? ''" />
                  <st-input [label]="t('org.s3.secret')" type="password" autocomplete="new-password" [(value)]="secretAccessKey" [error]="errors()['secretAccessKey'] ?? ''" />
                </div>
                @if (destinationChanged(s)) { <p class="warn small" role="status" data-testid="s3-keys-required">{{ t('org.s3.keysRequired') }}</p> }
                @if (!s.configured) {
                  <st-input [label]="t('org.s3.backfill')" inputmode="numeric" placeholder="0" [(value)]="backfill" [error]="errors()['backfillDays'] ?? ''" />
                  <p class="muted small">{{ t('org.s3.backfillHint') }}</p>
                }
                <label class="row switch"><st-toggle [label]="t('org.s3.sessions')" [(checked)]="includeSessions" /> <span>{{ t('org.s3.sessions') }}</span></label>
                <p class="muted small">{{ t('org.s3.sessionsHint') }}</p>
                <label class="row switch"><st-toggle [label]="t('org.s3.enabled')" [(checked)]="enabled" /> <span>{{ t('org.s3.enabled') }}</span></label>

                @if (testResult(); as r) {
                  <p role="status" [class]="r.ok ? 'ok small' : 'err small'" data-testid="s3-test-result">{{ r.ok ? t('org.s3.test.ok') : t(reasonKey(r.reason)) }}</p>
                }
                <div class="row">
                  <button st-button variant="primary" type="submit" [loading]="busy() === 'save'" [disabled]="!!busy() || !hasModule() || !canSubmit(s)">{{ t('org.s3.save') }}</button>
                  <button st-button type="button" [loading]="busy() === 'test'" [disabled]="!!busy() || !hasModule() || !canSubmit(s)" (click)="test()">{{ t('org.s3.test') }}</button>
                  @if (s.configured) {
                    <button st-button type="button" [loading]="busy() === 'run' || !!s.running" [disabled]="!!busy() || !!s.running || !hasModule() || !s.enabled" (click)="run()">{{ t('org.s3.run') }}</button>
                    <button st-button variant="danger" type="button" [disabled]="!!busy()" (click)="removing.set(true)">{{ t('org.s3.remove') }}</button>
                  }
                </div>
              </form>
            </section>
          }
        }
      </st-skeleton>
    }
    <st-confirm-sheet [(open)]="removing" [title]="t('org.s3.remove')" [message]="t('org.s3.removeConfirm')" [confirmLabel]="t('org.s3.remove')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `
    .card { max-width: 40rem; } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; }
    .grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: var(--sp-3); }
    .switch { cursor: pointer; } .warn { color: var(--warning-text, inherit); } .ok { color: var(--success-text, inherit); } .err { color: var(--danger-text); }
  `,
})
export class OrganizationS3Export {
  readonly orgId = input.required<string>();
  private readonly api = inject(OrganizationApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly state = signal<S3ExportView | null>(null);
  protected readonly hasModule = signal(true);
  protected readonly failed = signal(false);
  protected readonly endpoint = signal('');
  protected readonly region = signal('us-east-1');
  protected readonly bucket = signal('');
  protected readonly prefix = signal('');
  protected readonly accessKeyId = signal('');
  protected readonly secretAccessKey = signal('');
  protected readonly backfill = signal('');
  protected readonly includeSessions = signal(false);
  protected readonly enabled = signal(true);
  protected readonly errors = signal<Record<string, string>>({});
  protected readonly testResult = signal<{ ok: true } | { ok: false; reason: string } | null>(null);
  /** One guard for every mutation (save, test, run, remove): never two at once. */
  protected readonly busy = signal<'save' | 'test' | 'run' | 'remove' | null>(null);
  protected readonly removing = signal(false);
  protected readonly reasonKey = s3ReasonKey;
  /** A day as the server sends it (2026-12-07), written in the page language. */
  protected day(d: string | null | undefined): string { return d ? new Date(`${d}T00:00:00`).toLocaleDateString(this.i18n.lang(), { dateStyle: 'medium' }) : ''; }
  private poll: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    inject(DestroyRef).onDestroy(() => clearTimeout(this.poll));
    effect(() => {
      const id = this.orgId();
      // Another organization: drafts, errors and a pending confirmation belonged to the previous one.
      untracked(() => { this.reset(); this.removing.set(false); void this.load(id); });
    });
  }

  private current(id: string): boolean { return this.orgId() === id; }

  private reset() {
    clearTimeout(this.poll);
    this.accessKeyId.set(''); this.secretAccessKey.set(''); this.backfill.set(''); this.errors.set({}); this.testResult.set(null);
  }

  private fill(s: S3ExportView) {
    if (!s.configured) return;
    this.endpoint.set(s.endpoint ?? ''); this.region.set(s.region ?? ''); this.bucket.set(s.bucket ?? ''); this.prefix.set(s.prefix ?? '');
    this.includeSessions.set(!!s.includeSessions); this.enabled.set(!!s.enabled);
  }

  private async load(id: string): Promise<void> {
    this.state.set(null); this.failed.set(false);
    try {
      // Both requests start together; the settings failure is read after the module answer.
      const settings = firstValueFrom(this.api.s3Export(id)).then((v) => ({ v }), (e: unknown) => ({ e }));
      const m = await firstValueFrom(this.api.modules(id)).catch(() => null);
      let has = m ? m.modules['s3_export'] === true : true; // the server stays the one that enforces
      let s: S3ExportView;
      const r = await settings;
      try {
        if ('e' in r) throw r.e;
        s = r.v;
      } catch (e) {
        // Community build: the routes do not exist (404), and a module the organization lacks has nothing to read: show the premium card, not an error.
        if (e instanceof HttpErrorResponse && e.status === 404) { has = false; s = { configured: false }; }
        else if (!has) s = { configured: false };
        else throw e;
      }
      if (!this.current(id)) return;
      this.hasModule.set(has);
      this.fill(s); this.state.set(s);
      if (s.running) this.follow(id, 0);
    } catch { if (this.current(id)) this.failed.set(true); }
  }

  /** True when the form no longer points at the stored store (endpoint, region or bucket): the stored keys do not follow it. */
  protected destinationChanged(s: S3ExportView): boolean {
    return !!s.configured && (this.endpoint().trim() !== (s.endpoint ?? '') || this.region().trim() !== (s.region ?? '') || this.bucket().trim() !== (s.bucket ?? ''));
  }

  /** The keys are needed the first time, when replaced, and again whenever the endpoint, region or bucket changes; otherwise blank fields keep the stored ones. */
  protected canSubmit(s: S3ExportView): boolean {
    if (!this.region().trim() || !this.bucket().trim()) return false;
    const id = !!this.accessKeyId().trim(), secret = !!this.secretAccessKey().trim();
    return s.configured && !this.destinationChanged(s) ? id === secret : id && secret;
  }

  private body(s: S3ExportView): S3ExportInput | null {
    const n = this.backfill().trim();
    const days = n === '' ? 0 : Number(n);
    if (!s.configured && (!Number.isInteger(days) || days < 0 || days > 395)) { this.errors.set({ backfillDays: this.t('org.s3.invalid.backfillDays') }); return null; }
    return {
      endpoint: this.endpoint().trim(), region: this.region().trim(), bucket: this.bucket().trim(), prefix: this.prefix().trim(),
      accessKeyId: this.accessKeyId().trim(), secretAccessKey: this.secretAccessKey().trim(),
      includeSessions: this.includeSessions(), enabled: this.enabled(), ...(s.configured ? {} : { backfillDays: days }),
    };
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const s = this.state(), id = this.orgId();
    if (!s || this.busy() || !this.hasModule() || !this.canSubmit(s)) return;
    this.errors.set({}); this.testResult.set(null);
    const body = this.body(s);
    if (!body) return;
    this.busy.set('save');
    try {
      const v = await firstValueFrom(this.api.saveS3Export(id, body));
      if (!this.current(id)) return;
      this.state.set(v); this.fill(v); this.accessKeyId.set(''); this.secretAccessKey.set('');
      this.toasts.show(this.t('org.s3.saved'), 'success');
    } catch (err) {
      if (!this.current(id)) return;
      const key = s3SaveErrorKey(err);
      const field = err instanceof HttpErrorResponse ? (err.error?.field as string | undefined) : undefined;
      if (field && key.startsWith('org.s3.invalid.')) this.errors.set({ [field]: this.t(key) }); else this.toasts.show(this.t(key), 'error');
    } finally { this.busy.set(null); }
  }

  protected async test(): Promise<void> {
    const s = this.state(), id = this.orgId();
    if (!s || this.busy() || !this.hasModule() || !this.canSubmit(s)) return;
    this.errors.set({}); this.testResult.set(null);
    const body = this.body(s);
    if (!body) return;
    this.busy.set('test');
    try {
      const r = await firstValueFrom(this.api.testS3Export(id, body));
      if (this.current(id)) this.testResult.set(r);
    } catch (err) { if (this.current(id)) this.testResult.set({ ok: false, reason: err instanceof HttpErrorResponse && err.status === 402 ? 'module_required' : 'failed' }); }
    finally { this.busy.set(null); }
  }

  protected async run(): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set('run');
    const lastRun = this.state()?.lastRunAt ?? null;
    try {
      const { started } = await firstValueFrom(this.api.runS3Export(id));
      if (!this.current(id)) return;
      await this.refresh(id);
      this.follow(id, 0, () => {
        // The server only dates a run that had a finished day to export.
        const s = this.state();
        if (started && !s?.lastError && (s?.lastRunAt ?? null) === lastRun) this.toasts.show(this.t('org.s3.nothing'), 'info');
      });
    } catch (err) { if (this.current(id)) this.toasts.show(this.t(s3SaveErrorKey(err)), 'error'); }
    finally { this.busy.set(null); }
  }

  private async refresh(id: string): Promise<void> {
    const v = await firstValueFrom(this.api.s3Export(id));
    if (this.current(id)) this.state.set(v);
  }

  /** While a run is going, re-read the status every couple of seconds (bounded), then stop; `done` is called when it has ended. */
  private follow(id: string, n: number, done?: () => void): void {
    clearTimeout(this.poll);
    this.poll = setTimeout(async () => {
      if (!this.current(id)) return;
      let read = true;
      try { await this.refresh(id); } catch { read = false; /* next poll */ }
      if (!this.current(id)) return;
      if (this.state()?.running) { if (n < MAX_POLLS) this.follow(id, n + 1, done); }
      else if (read) done?.();
    }, POLL_MS);
  }

  protected async remove(): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set('remove');
    try {
      const v = await firstValueFrom(this.api.removeS3Export(id));
      if (!this.current(id)) return;
      this.state.set(v); this.reset();
      this.endpoint.set(''); this.bucket.set(''); this.prefix.set(''); this.includeSessions.set(false); this.enabled.set(true);
      this.toasts.show(this.t('org.s3.removed'), 'success');
    } catch { if (this.current(id)) this.toasts.show(this.t('org.s3.saveFailed'), 'error'); } finally { this.busy.set(null); }
  }
}
