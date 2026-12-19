import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Input, Skeleton, Toasts } from '../../ui';
import { AdminAiStatus, AdminApi } from './admin.api';
import { errorText } from './admin-common';
import { parseAiCap, problemOf } from './admin.logic';
import { LoadError } from '../observe/load-error';

/**
 * Administration > AI summaries. The instance key (ANTHROPIC_API_KEY) lives in the server environment, so this page only says whether it is
 * set; the monthly allowance per organization is a business setting, stored in the database and edited here.
 */
@Component({
  selector: 'st-admin-ai',
  imports: [Badge, Button, Input, LoadError, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (absent()) {
      <section class="card stack" data-test="ai-absent">
        <h2>{{ t('admin.tab.ai') }}</h2>
        <p>{{ t('admin.ai.absent') }}</p>
      </section>
    } @else if (error() && !data()) {
      <st-load-error [message]="error()" (retry)="load()" />
    } @else if (data(); as d) {
      <section class="card stack" aria-labelledby="ai-key">
        <div class="row head">
          <h2 id="ai-key">{{ t('admin.ai.key') }}</h2>
          <st-badge [tone]="d.configured ? 'success' : 'warning'" data-test="ai-key-status">{{ t(d.configured ? 'admin.ai.keySet' : 'admin.ai.keyMissing') }}</st-badge>
        </div>
        @if (d.configured) {
          <p>{{ t('admin.ai.keySetHint', { model: d.model ?? '-' }) }}</p>
        } @else {
          <p>{{ t('admin.ai.keyMissingHint') }}</p>
          <pre class="code" tabindex="0"><code>ANTHROPIC_API_KEY=sk-ant-...</code></pre>
        }
        <p class="muted small">{{ t('admin.ai.keyNever') }}</p>
      </section>

      <section class="card stack" aria-labelledby="ai-cap">
        <h2 id="ai-cap">{{ t('admin.ai.cap') }}</h2>
        <p class="muted small">{{ t('admin.ai.capHint') }}</p>
        <form class="row form" (submit)="save($event)">
          <st-input [label]="t('admin.ai.capLabel')" inputmode="numeric" [value]="draft()" (valueChange)="draft.set($event)" [error]="draftError()" />
          <button st-button variant="primary" type="submit" [loading]="saving()" [disabled]="saving() || !dirty() || !!draftError()">{{ t('admin.save') }}</button>
        </form>
        @if (d.updatedAt) { <p class="muted small">{{ t('admin.ai.updated', { date: i18n.date(d.updatedAt) }) }}</p> }
      </section>

      <section class="card stack" aria-labelledby="ai-use">
        <h2 id="ai-use">{{ t('admin.ai.month', { period: d.period }) }}</h2>
        <p data-test="ai-month">{{ t('admin.ai.monthUse', { n: i18n.number(d.usedThisMonth), orgs: i18n.number(d.organizationsThisMonth) }) }}</p>
        <p class="muted small">{{ t('admin.ai.cost') }}</p>
      </section>
    } @else {
      <section class="card"><st-skeleton [loading]="true" [lines]="4" /></section>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-4); align-content: start; }
    p { margin: 0; max-width: 72ch; } h2 { margin: 0; }
    .head { align-items: center; gap: var(--sp-2); flex-wrap: wrap; }
    .form { align-items: end; gap: var(--sp-2); flex-wrap: wrap; } .form st-input { width: 14rem; }
    .code { margin: 0; padding: var(--sp-3) var(--sp-4); background: var(--surface-2); border-radius: var(--r-control); overflow-x: auto; font-family: var(--font-mono); font-size: var(--fs-13); }
    .code:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  `,
})
export class AdminAiPage implements OnInit {
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  private readonly toasts = inject(Toasts);

  protected readonly data = signal<AdminAiStatus | null>(null);
  protected readonly error = signal('');
  /** The instance runs without the commercial edition: the routes do not exist. */
  protected readonly absent = signal(false);
  protected readonly saving = signal(false);
  protected readonly draft = signal('');
  protected readonly draftError = computed(() => (parseAiCap(this.draft()) === undefined ? this.t('admin.ai.capInvalid') : ''));
  protected readonly dirty = computed(() => parseAiCap(this.draft()) !== this.data()?.summariesPerMonth);

  ngOnInit(): void { void this.load(); }

  protected async load(): Promise<void> {
    try {
      const d = await firstValueFrom(this.api.aiSummaries());
      this.data.set(d); this.draft.set(String(d.summariesPerMonth)); this.error.set('');
    } catch (e) {
      if (problemOf(e).kind === 'missing') { this.absent.set(true); return; }
      this.error.set(errorText(this.t, e, 'admin.err.load'));
    }
  }

  protected async save(ev: Event): Promise<void> {
    ev.preventDefault();
    const n = parseAiCap(this.draft());
    if (n === undefined || this.saving()) return;
    this.saving.set(true);
    try {
      const d = await firstValueFrom(this.api.updateAiSummaries(n));
      this.data.set(d); this.draft.set(String(d.summariesPerMonth));
      this.toasts.show(this.t('admin.ai.saved'));
    } catch (e) {
      this.toasts.show(errorText(this.t, e), 'error');
    } finally { this.saving.set(false); }
  }
}
