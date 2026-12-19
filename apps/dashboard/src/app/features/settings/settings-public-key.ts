import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, ConfirmSheet, Select, Sheet, Toasts } from '../../ui';
import { SettingsApi } from './settings.api';

/** Overlap choices offered when rotating the public key (the server accepts 0 to 30 days). */
export const OVERLAP_DAYS = ['0', '1', '7', '14', '30'];

/** Public (ingestion) key of the project: rotate it, with a period during which the old key still works, or end that period early. */
@Component({
  selector: 'st-settings-public-key',
  imports: [Badge, Button, ConfirmSheet, Select, Sheet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (project(); as p) {
      <section class="card stack" aria-labelledby="pk-title">
        <header class="card-head">
          <div><h2 id="pk-title">{{ t('pk.title') }}</h2><p class="muted small">{{ t('pk.hint') }}</p></div>
          @if (ws.isAdmin() && ws.can('manage_project')) { <button st-button type="button" (click)="open()">{{ t('pk.rotate') }}</button> }
        </header>
        <dl class="keys">
          <dt>{{ t('pk.current') }}</dt>
          <dd class="row"><code data-testid="pk-current">{{ p.publicKey }}</code><st-badge tone="success">{{ t('keys.active') }}</st-badge></dd>
          @if (overlap(); as o) {
            <dt>{{ t('pk.previous') }}</dt>
            <dd class="row"><code data-testid="pk-previous">{{ o.key }}</code><st-badge>{{ t('pk.until', { date: i18n.date(o.until) }) }}</st-badge>
              @if (ws.isAdmin() && ws.can('manage_project')) { <button st-button size="sm" variant="danger" type="button" (click)="dropping.set(true)">{{ t('pk.dropNow') }}</button> }
            </dd>
          }
        </dl>
        @if (overlap()) { <p class="muted small" role="status">{{ t('pk.overlapHint') }}</p> }
      </section>
    }

    <st-sheet [(open)]="rotating" [title]="t('pk.rotate')">
      <form class="stack" (submit)="rotate($event)" novalidate>
        <p class="small">{{ t('pk.rotateHint') }}</p>
        <st-select [label]="t('pk.overlap')" [options]="options()" [(value)]="days" />
        <p class="muted small">{{ days() === '0' ? t('pk.overlapNone') : t('pk.overlapSome', { days: days() }) }}</p>
        <div class="row"><button st-button variant="primary" type="submit" [loading]="busy()">{{ t('pk.rotate') }}</button></div>
      </form>
    </st-sheet>
    <st-confirm-sheet [(open)]="dropping" [title]="t('pk.dropNow')" [message]="t('pk.dropConfirm')" [danger]="true" [confirmLabel]="t('pk.dropNow')" (confirmed)="drop()" />
  `,
  styles: `
    .keys { display: grid; grid-template-columns: max-content 1fr; gap: var(--sp-2) var(--sp-4); margin: 0; align-items: center; } dt { font-weight: 560; } dd { margin: 0; }
    code { overflow-wrap: anywhere; user-select: all; }
  `,
})
export class SettingsPublicKey {
  protected readonly ws = inject(Workspace);
  private readonly api = inject(SettingsApi);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly project = this.ws.project;
  protected readonly rotating = signal(false);
  protected readonly dropping = signal(false);
  protected readonly busy = signal(false);
  protected readonly days = signal('7');
  protected readonly options = computed(() => OVERLAP_DAYS.map((d) => ({ value: d, label: d === '0' ? this.t('pk.days0') : this.t('pk.days', { days: d }) })));
  /** The previous key, while its overlap has not run out (the server stops accepting it at that moment, whatever the row still says). */
  protected readonly overlap = computed(() => {
    const p = this.project();
    const until = p?.previousKeyExpiresAt;
    return p?.previousPublicKey && until && new Date(until).getTime() > Date.now() ? { key: p.previousPublicKey, until } : null;
  });

  protected open(): void { this.days.set('7'); this.rotating.set(true); }

  protected async rotate(e: Event): Promise<void> {
    e.preventDefault();
    const p = this.project();
    if (!p || this.busy()) return;
    this.busy.set(true);
    try {
      const r = await firstValueFrom(this.api.rotatePublicKey(p.id, Number(this.days())));
      this.ws.projects.update((l) => l.map((x) => (x.id === p.id ? { ...x, ...r } : x)));
      this.rotating.set(false);
      this.toasts.show(this.t('pk.rotated'), 'success');
    } catch { this.toasts.show(this.t('pk.failed'), 'error'); } finally { this.busy.set(false); }
  }

  protected async drop(): Promise<void> {
    const p = this.project();
    if (!p) return;
    try {
      await firstValueFrom(this.api.dropPreviousPublicKey(p.id));
      this.ws.projects.update((l) => l.map((x) => (x.id === p.id ? { ...x, previousPublicKey: null, previousKeyExpiresAt: null } : x)));
      this.toasts.show(this.t('pk.dropped'), 'success');
    } catch { this.toasts.show(this.t('pk.failed'), 'error'); }
  }
}
