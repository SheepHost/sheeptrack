import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Badge, Button, Column, EmptyState, Input, Table } from '../../ui';
import { LoadError } from '../observe/load-error';
import { Select } from '../../ui/select';
import { AuditEntry, Member, OrganizationApi } from './organization.api';
import { OrganizationAuditAdvanced } from './organization-audit-advanced';

/** Filter by exact action and by free text over actor/target/metadata. */
export function filterAudit(rows: AuditEntry[], action: string, q: string): AuditEntry[] {
  const needle = q.trim().toLowerCase();
  return rows.filter((r) => (!action || r.action === action) && (!needle || `${r.actor} ${r.target ?? ''} ${JSON.stringify(r.metadata)}`.toLowerCase().includes(needle)));
}

const PAGE = 200;

@Component({
  selector: 'st-organization-audit',
  imports: [Badge, Button, EmptyState, Input, LoadError, OrganizationAuditAdvanced, Select, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (forbidden()) {
      <st-empty-state [title]="t('org.adminOnly')" />
    } @else if (advanced() === 'loading') {
      <st-table [columns]="columns()" [rows]="[]" [loading]="true" [caption]="t('org.audit')" />
    } @else if (advanced() === 'yes') {
      <st-organization-audit-advanced [orgId]="orgId()" [members]="members()" />
    } @else {
      <section class="card stack" role="region" [attr.aria-label]="t('premium.module.audit_log_advanced')" data-test="audit-locked">
        <div class="row"><st-badge tone="primary">{{ t('premium.badge') }}</st-badge><h2>{{ t('premium.module.audit_log_advanced') }}</h2></div>
        <p class="muted">{{ t('org.audit.adv.teaser') }}</p>
        <p class="muted">{{ t('premium.module.audit_log_advanced.hint') }}</p>
      </section>
      <div class="filters">
        <st-select [label]="t('org.audit.action')" [options]="actionOptions()" [(value)]="action" />
        <st-input [label]="t('org.audit.search')" type="search" [(value)]="query" />
      </div>
      @if (failed()) { <st-load-error [message]="t('org.audit.failed')" (retry)="load(older())" /> }
      <st-table [columns]="columns()" [rows]="shown()" [loading]="loading()" [caption]="t('org.audit')" [emptyTitle]="t('org.audit.empty')" csvName="audit-log" [stack]="true" />
      @if (more()) { <div class="row"><button st-button type="button" [loading]="loading()" (click)="load(true)">{{ t('org.audit.older') }}</button></div> }
    }
  `,
  styles: `:host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); } .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .filters { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); align-items: end; }`,
})
export class OrganizationAudit {
  readonly orgId = input.required<string>();
  readonly members = input<Member[]>([]);
  private readonly api = inject(OrganizationApi);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly rows = signal<AuditEntry[]>([]);
  protected readonly loading = signal(true);
  protected readonly forbidden = signal(false);
  /** Does the organization have the advanced audit log? Asked to the server (GET /modules), which is the one that enforces it. */
  protected readonly advanced = signal<'loading' | 'yes' | 'no'>('loading');
  protected readonly more = signal(false);
  protected readonly failed = signal(false);
  /** True when the failed request was for an older page: retrying must ask for that page again, not restart the list. */
  protected readonly older = signal(false);
  /** X-Next-Cursor of the last page loaded: where "older" continues (null on the last page). */
  private cursor: string | null = null;
  protected readonly action = signal('');
  protected readonly query = signal('');
  protected readonly shown = computed(() => filterAudit(this.rows(), this.action(), this.query()));
  protected readonly actionOptions = computed(() => [{ value: '', label: this.t('org.audit.all') }, ...[...new Set(this.rows().map((r) => r.action))].sort((a, b) => Number(a > b) - Number(a < b)).map((a) => ({ value: a, label: a }))]);
  protected readonly columns = computed<Column<AuditEntry>[]>(() => [
    { key: 'ts', label: this.t('org.audit.when'), value: (r) => this.i18n.date(r.ts) },
    { key: 'actor', label: this.t('org.audit.actor'), value: (r) => this.who(r.actor) },
    { key: 'action', label: this.t('org.audit.action') },
    { key: 'target', label: this.t('org.audit.target'), value: (r) => r.target ?? '' },
  ]);

  constructor() {
    effect(() => {
      const id = this.orgId();
      untracked(() => {
        this.advanced.set('loading');
        firstValueFrom(this.api.modules(id)).then(
          // A reply without `modules` (an older server, a proxy page) means no advanced log: fall back to the basic one, never stay on loading.
          (m) => { if (this.orgId() === id) { const on = !!m?.modules?.['audit_log_advanced']; this.advanced.set(on ? 'yes' : 'no'); if (!on) void this.load(false); } },
          (e) => { if (this.orgId() === id) { this.advanced.set('no'); this.forbidden.set((e as { status?: number }).status === 403); if (!this.forbidden()) void this.load(false); } },
        );
      });
    });
  }

  private who(actor: string): string {
    const m = this.members().find((x) => actor === `user:${x.userId}`);
    return m ? m.email : actor.length > 20 ? actor.slice(0, 13) + '…' : actor;
  }

  private gen = 0;

  protected async load(older: boolean): Promise<void> {
    // Another organization (or a reload) starts a new generation: an answer for the previous one is dropped, never shown.
    const gen = older ? this.gen : ++this.gen;
    this.loading.set(true); this.forbidden.set(false); this.failed.set(false); this.older.set(older);
    try {
      const page = await this.api.audit(this.orgId(), PAGE, older ? this.cursor : null);
      if (gen !== this.gen) return;
      this.rows.set(older ? [...this.rows(), ...page.items] : page.items); this.cursor = page.nextCursor; this.more.set(page.nextCursor !== null);
    } catch (e) {
      if (gen !== this.gen) return;
      const forbidden = (e as { status?: number }).status === 403;
      // A failed refresh of the first page must not leave stale rows of another organisation; a failed older page keeps what is shown.
      if (!older) { this.rows.set([]); this.more.set(false); }
      this.forbidden.set(forbidden); this.failed.set(!forbidden);
    } finally { if (gen === this.gen) this.loading.set(false); }
  }
}
