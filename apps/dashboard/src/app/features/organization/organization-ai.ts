import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, EmptyState, Input, Skeleton, Toasts } from '../../ui';
import { AiSettings, OrganizationApi } from './organization.api';

/** Maps a refused save to a message: bad format, key refused by Anthropic, or anything else. */
export const aiKeyErrorKey = (e: unknown): string =>
  e instanceof HttpErrorResponse && e.status === 400 ? (e.error?.reason === 'refused' ? 'org.ai.refused' : 'org.ai.format') : 'org.ai.saveFailed';

/** Organization > AI: the organization's own Anthropic API key for the replay summaries (admins only). */
@Component({
  selector: 'st-organization-ai',
  imports: [Badge, Button, ConfirmSheet, EmptyState, Input, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (failed()) {
      <st-empty-state [title]="t('org.ai.loadFailed')" />
    } @else {
      <st-skeleton [loading]="!state()" [lines]="4">
        @if (state(); as s) {
          <section class="stack card">
            <h2>{{ t('org.ai.title') }}</h2>
            <p class="muted small">{{ t('org.ai.hint') }}</p>
            <p class="row">
              @switch (s.source) {
                @case ('organization') { <st-badge tone="success">{{ t('org.ai.own', { hint: s.keyHint ?? '' }) }}</st-badge> <span class="muted small">{{ t('org.ai.setAt', { date: i18n.date(s.setAt!) }) }}</span> }
                @case ('instance') { <st-badge tone="primary">{{ t('org.ai.instance') }}</st-badge> }
                @default { <st-badge>{{ t('org.ai.off') }}</st-badge> }
              }
              <span class="muted small">{{ t('org.ai.model', { model: s.model }) }}</span>
            </p>
            <form class="stack" (submit)="save($event)" novalidate>
              <st-input [label]="s.source === 'organization' ? t('org.ai.replace') : t('org.ai.key')" type="password" autocomplete="off" placeholder="sk-ant-…" [(value)]="key" [error]="error()" />
              <p class="muted small">{{ t('org.ai.where') }} <a href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer">console.anthropic.com</a></p>
              <div class="row">
                <button st-button variant="primary" type="submit" [loading]="busy()" [disabled]="!key().trim()">{{ t('org.ai.save') }}</button>
                @if (s.source === 'organization') { <button st-button variant="danger" type="button" [disabled]="busy()" (click)="removing.set(true)">{{ t('org.ai.remove') }}</button> }
              </div>
            </form>
          </section>
        }
      </st-skeleton>
    }
    <st-confirm-sheet [(open)]="removing" [title]="t('org.ai.remove')" [message]="t('org.ai.removeConfirm')" [confirmLabel]="t('org.ai.remove')" [danger]="true" (confirmed)="remove()" />
  `,
  styles: `.card { max-width: 40rem; } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; }`,
})
export class OrganizationAi {
  readonly orgId = input.required<string>();
  private readonly api = inject(OrganizationApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly state = signal<AiSettings | null>(null);
  protected readonly failed = signal(false);
  protected readonly key = signal('');
  protected readonly error = signal('');
  /** One guard for every key mutation (save, remove): never two at once. */
  protected readonly busy = signal(false);
  protected readonly removing = signal(false);

  constructor() {
    effect(() => {
      const id = this.orgId();
      // Another organization: the draft key, its error and a pending confirmation belonged to the previous one.
      untracked(() => { this.key.set(''); this.error.set(''); this.removing.set(false); void this.load(id); });
    });
  }

  /** Responses are applied only while the organization that asked is still the one shown. */
  private current(id: string): boolean { return this.orgId() === id; }

  private async load(id: string): Promise<void> {
    this.state.set(null); this.failed.set(false);
    try { const s = await firstValueFrom(this.api.ai(id)); if (this.current(id)) this.state.set(s); }
    catch { if (this.current(id)) this.failed.set(true); }
  }

  protected async save(e: Event): Promise<void> {
    e.preventDefault();
    const k = this.key().trim(), id = this.orgId();
    if (!k || this.busy()) return;
    this.error.set(''); this.busy.set(true);
    try {
      const s = await firstValueFrom(this.api.setAiKey(id, k));
      if (!this.current(id)) return;
      this.state.set(s); this.key.set('');
      this.toasts.show(this.t(s.checked ? 'org.ai.saved' : 'org.ai.savedUnchecked'), s.checked ? 'success' : 'info');
    } catch (err) { if (this.current(id)) this.error.set(this.t(aiKeyErrorKey(err))); } finally { this.busy.set(false); }
  }

  protected async remove(): Promise<void> {
    const id = this.orgId();
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const s = await firstValueFrom(this.api.removeAiKey(id));
      if (!this.current(id)) return;
      this.state.set(s); this.toasts.show(this.t('org.ai.removed'), 'success');
    } catch { if (this.current(id)) this.toasts.show(this.t('org.ai.saveFailed'), 'error'); } finally { this.busy.set(false); }
  }
}
