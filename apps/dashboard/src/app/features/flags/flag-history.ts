import { ChangeDetectionStrategy, Component, effect, inject, input, output, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { CohortLite, FlagHistoryRow, FlagRow, FlagsApi } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { Badge, Button, ConfirmSheet, EmptyState, Skeleton, Toasts } from '../../ui';
import { DiffLine, diffSnapshots, fieldText } from './flag.model';

/** Change history with before/after diff and rollback (restores that version's "after" as a new version). */
@Component({
  selector: 'st-flag-history',
  imports: [Badge, Button, ConfirmSheet, EmptyState, Skeleton],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <st-skeleton [loading]="loading()" [lines]="5">
      @if (failed()) {
        <st-empty-state [title]="t('flags.loadError')"><button st-button type="button" (click)="load()">{{ t('flags.retry') }}</button></st-empty-state>
      } @else if (!entries().length) {
        <st-empty-state [title]="t('flags.history.empty')" />
      } @else {
        <ol class="list">
          @for (e of entries(); track e.id) {
            <li class="card">
              <div class="head">
                <st-badge tone="primary">v{{ e.version }}</st-badge>
                <span class="small muted">{{ i18n.date(e.changedAt) }} · {{ e.changedBy ? e.changedBy.slice(0, 8) : t('flags.history.system') }}</span>
                @if (e.version === flag().version) { <st-badge>{{ t('flags.history.current') }}</st-badge> }
                @else if (canWrite() && e.after) {
                  <button st-button size="sm" type="button" class="end" (click)="target.set(e); confirm.set(true)">{{ t('flags.history.rollback') }}</button>
                }
              </div>
              @if (!e.before) { <p class="small muted">{{ t('flags.history.created') }}</p> }
              <dl class="diff">
                @for (d of diff(e); track d.field) {
                  <dt class="small" [attr.title]="d.field">{{ fieldLabel(d.field) }}</dt>
                  <dd>@if (d.before) { <del class="small">{{ d.before }}</del> } @if (d.after) { <ins class="small">{{ d.after }}</ins> }</dd>
                }
              </dl>
            </li>
          }
        </ol>
      }
    </st-skeleton>
    <st-confirm-sheet [(open)]="confirm" [title]="t('flags.history.rollbackTitle', { n: target()?.version ?? 0 })" [message]="t('flags.history.rollbackMsg')"
      [confirmLabel]="t('flags.history.rollback')" [requireText]="flag().environment === 'prod' ? flag().key : ''" (confirmed)="rollback()" />
  `,
  styles: `
    .list { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-3); }
    .head { display: flex; align-items: center; gap: var(--sp-2); flex-wrap: wrap; } .end { margin-left: auto; }
    .diff { display: grid; grid-template-columns: max-content 1fr; gap: var(--sp-1) var(--sp-3); margin: var(--sp-2) 0 0; }
    dt { color: var(--text-2); } dd { margin: 0; display: grid; gap: 2px; min-width: 0; overflow-wrap: anywhere; white-space: pre-line; }
    del { color: var(--danger-text); } ins { color: var(--success-text); text-decoration: none; }
    del::before { content: '- '; } ins::before { content: '+ '; }
  `,
})
export class FlagHistory {
  readonly projectId = input.required<string>();
  readonly flag = input.required<FlagRow>();
  readonly cohorts = input<CohortLite[]>([]);
  readonly canWrite = input(false);
  readonly rolledBack = output<FlagRow>();
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(FlagsApi);
  private readonly toasts = inject(Toasts);
  protected readonly entries = signal<FlagHistoryRow[]>([]);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly confirm = signal(false);
  protected readonly target = signal<FlagHistoryRow | null>(null);
  private seen = '';

  constructor() {
    effect(() => {
      const key = `${this.flag().id}@${this.flag().version}`;
      untracked(() => { if (key !== this.seen) { this.seen = key; void this.load(); } });
    });
  }

  protected diff(e: FlagHistoryRow): DiffLine[] { return diffSnapshots(e.before, e.after, (field, v) => fieldText(field, v, this.i18n, this.cohorts())); }

  /** Translated name of a changed field; an unknown one (newer server) shows its raw name. */
  protected fieldLabel(field: string): string {
    const k = this.t('flags.field.' + field);
    return k === 'flags.field.' + field ? field : k;
  }

  protected async load(): Promise<void> {
    const key = this.seen, stale = () => key !== this.seen; // another flag or version was opened meanwhile
    this.loading.set(true); this.failed.set(false);
    try {
      const rows = await firstValueFrom(this.api.history(this.projectId(), this.flag().id));
      if (!stale()) this.entries.set(rows);
    } catch { if (!stale()) this.failed.set(true); } finally { if (!stale()) this.loading.set(false); }
  }

  protected async rollback(): Promise<void> {
    const v = this.target()?.version;
    if (!v) return;
    try {
      const row = await firstValueFrom(this.api.rollback(this.projectId(), this.flag().id, v));
      this.toasts.show(this.t('flags.history.done', { n: v }), 'success');
      this.rolledBack.emit(row);
    } catch { this.toasts.show(this.t('flags.history.failed'), 'error'); }
  }
}
