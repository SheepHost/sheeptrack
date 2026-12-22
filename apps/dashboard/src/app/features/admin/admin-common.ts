import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Button, EmptyState } from '../../ui';
import { AdminApi, AdminJournalEntry } from './admin.api';
import { problemOf } from './admin.logic';

type T = I18n['t'];

/** A sentence for the operator: what failed and what to do, never a status code or an object dump. */
export function errorText(t: T, e: unknown, fallback = 'admin.err.generic'): string {
  const p = problemOf(e);
  const n = p.body['organizations'];
  if (p.kind === 'offline') return t('admin.err.offline');
  if (p.kind === 'denied') return t('admin.err.denied');
  if (p.kind === 'missing') return t('admin.err.missing');
  if (p.kind === 'conflict' && typeof n === 'number') return t('admin.err.planInUse', { n });
  if (p.kind === 'conflict' && p.body['subscriptionActive']) return t('admin.err.subscriptionActive');
  if (p.kind === 'conflict' && p.body['error'] === 'price_registered') return t('admin.err.priceRegistered');
  if ((p.kind === 'conflict' || p.kind === 'invalid') && p.message) return p.message;
  return t(fallback);
}

export const subscriptionTone = (status: string): 'success' | 'warning' | 'danger' | 'neutral' =>
  status === 'active' || status === 'trialing' ? 'success' : status === 'past_due' || status === 'unpaid' || status === 'incomplete' ? 'warning' : 'neutral';

/** Readable action name; an action this version does not know shows as written (never blank). */
export function actionLabel(t: T, action: string): string {
  const key = `admin.action.${action}`;
  const s = t(key);
  return s === key ? action : s;
}

/** The operator's journal as a table: when, who, what, on what. Loads older entries on demand. */
@Component({
  selector: 'st-admin-journal',
  imports: [Button, EmptyState, RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (items().length) {
      <div class="scroll" tabindex="0" [attr.aria-label]="t('admin.journal')">
        <table>
          <caption class="sr-only">{{ t('admin.journal') }}</caption>
          <thead><tr><th scope="col">{{ t('admin.journal.when') }}</th><th scope="col">{{ t('admin.journal.who') }}</th><th scope="col">{{ t('admin.journal.what') }}</th><th scope="col">{{ t('admin.journal.target') }}</th></tr></thead>
          <tbody>
            @for (e of items(); track e.id) {
              <tr>
                <td class="num nowrap" [title]="e.ts">{{ i18n.date(e.ts) }}</td>
                <td>{{ e.actorEmail ?? e.actor }}</td>
                <td>{{ actionLabel(e.action) }}</td>
                <td>@if (e.organizationId && !hideOrg()) { <a [routerLink]="['/admin/organizations', e.organizationId]">{{ t('admin.journal.org') }}</a> } @else if (e.target) { <span class="mono small">{{ e.target }}</span> } @else { <span class="muted">-</span> }</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (more() && !exhausted()) {
        <div class="row">
          <button st-button size="sm" type="button" [loading]="busy()" [disabled]="busy()" (click)="loadMore()">{{ t('admin.journal.more') }}</button>
          @if (failed()) { <span class="err small" role="alert">{{ t('admin.err.generic') }}</span> }
        </div>
      }
    } @else {
      <st-empty-state [title]="t('admin.journal.empty')" />
    }
  `,
  styles: `
    .scroll { overflow-x: auto; position: relative; } table { width: 100%; border-collapse: collapse; font-size: var(--fs-13); }
    /* Phones: what happened comes first. Line 1 = action and target, line 2 = date and who, no sideways scroll. */
    @media (max-width: 480px) {
      thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
      table, tbody { display: block; }
      tr { display: grid; grid-template-columns: auto minmax(0, 1fr); grid-template-areas: 'what target' 'when who'; gap: 2px var(--sp-2); padding: var(--sp-2) 0; border-bottom: 1px solid var(--border); }
      tr:last-child { border-bottom: 0; }
      td, :host-context(.card) td:first-child { display: block; padding: 0; border: 0; min-width: 0; }
      td:nth-child(1) { grid-area: when; } td:nth-child(2) { grid-area: who; overflow-wrap: anywhere; }
      td:nth-child(3) { grid-area: what; font-weight: 600; } td:nth-child(4) { grid-area: target; }
      td:nth-child(1), td:nth-child(2) { color: var(--text-2); font-size: var(--fs-12); }
    }
    th { text-align: left; font-weight: 500; color: var(--text-2); padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--border); white-space: nowrap; }
    td { padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--border); vertical-align: top; } tr:last-child td { border-bottom: 0; }
    :host-context(.card) :is(th, td):first-child { padding-left: 0; } .nowrap { white-space: nowrap; } .mono { font-family: var(--font-mono); overflow-wrap: anywhere; }
    .err { color: var(--danger-text); }
  `,
})
export class AdminJournal {
  readonly items = input.required<AdminJournalEntry[]>();
  /** The organization sheet already is that organization: no link back to it. */
  readonly hideOrg = input(false);
  /** Offer "older entries" (the overview; the organization sheet shows its last entries only). */
  readonly more = input(false);
  readonly older = output<AdminJournalEntry[]>();
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(AdminApi);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly exhausted = signal(false);
  protected actionLabel(a: string) { return actionLabel(this.t, a); }

  protected async loadMore() {
    const last = this.items().at(-1);
    if (!last || this.busy()) return;
    this.busy.set(true); this.failed.set(false);
    try {
      const page = await firstValueFrom(this.api.journal(last.id));
      const seen = new Set(this.items().map((e) => e.id));
      if (!page.nextBefore) this.exhausted.set(true);
      this.older.emit(page.items.filter((e) => !seen.has(e.id)));
    } catch { this.failed.set(true); } finally { this.busy.set(false); }
  }
}
