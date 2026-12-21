import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n';
import { Button, Column, Input, Table } from '../../ui';
import { AuditEntry, AuditExportFormat, AuditFilters, AuditRetention, Member, OrganizationApi } from './organization.api';
import { AuditForm, EMPTY_AUDIT_FORM, toFilters } from './organization-audit.logic';

/** Advanced audit log (module audit_log_advanced): filters on actor, action, target and dates, older pages by cursor, CSV / NDJSON export. */
@Component({
  selector: 'st-organization-audit-advanced',
  imports: [Button, Input, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="filters" (submit)="$event.preventDefault(); apply()" data-test="audit-filters">
      <st-input [label]="t('org.audit.adv.actor')" [value]="form().actor" (valueChange)="set('actor', $event)" />
      <st-input [label]="t('org.audit.adv.action')" [value]="form().action" (valueChange)="set('action', $event)" placeholder="member.*" />
      <st-input [label]="t('org.audit.adv.target')" type="search" [value]="form().q" (valueChange)="set('q', $event)" />
      <st-input [label]="t('org.audit.adv.from')" type="date" [value]="form().from" (valueChange)="set('from', $event)" />
      <st-input [label]="t('org.audit.adv.to')" type="date" [value]="form().to" (valueChange)="set('to', $event)" />
      <div class="row">
        <button st-button type="submit" variant="primary" [loading]="loading()">{{ t('org.audit.adv.apply') }}</button>
        <button st-button type="button" variant="ghost" (click)="reset()">{{ t('org.audit.adv.reset') }}</button>
      </div>
    </form>
    @if (formError()) { <p class="err" role="alert" data-test="audit-error">{{ formError() }}</p> }
    <div class="row between">
      <p class="muted small" data-test="audit-retention">{{ retentionText() }}</p>
      @if (canExport()) {
        <div class="row">
          <a st-button size="sm" variant="secondary" [href]="exportUrl('csv')" download data-test="export-csv">{{ t('org.audit.adv.exportCsv') }}</a>
          <a st-button size="sm" variant="secondary" [href]="exportUrl('ndjson')" download data-test="export-ndjson">{{ t('org.audit.adv.exportNdjson') }}</a>
        </div>
      }
    </div>
    <st-table [columns]="columns()" [rows]="rows()" [loading]="loading() && !rows().length" [caption]="t('org.audit')" [emptyTitle]="t('org.audit.empty')" [stack]="true" />
    @if (cursor()) { <div class="row"><button st-button type="button" [loading]="loading()" (click)="load(true)" data-test="audit-older">{{ t('org.audit.older') }}</button></div> }
  `,
  styles: `
    :host { display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp-4); }
    .filters { display: grid; gap: var(--sp-3); grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr)); align-items: end; }
    .filters .row { grid-column: 1 / -1; } /* both buttons on one line, not stacked in the last cell */
    .row { display: flex; gap: var(--sp-3); align-items: center; flex-wrap: wrap; } .between { justify-content: space-between; }
    .err { color: var(--danger-text); }
  `,
})
export class OrganizationAuditAdvanced {
  readonly orgId = input.required<string>();
  readonly members = input<Member[]>([]);
  /** The export routes need export_data, which a custom role can take away. */
  readonly canExport = input(true);
  private readonly api = inject(OrganizationApi);
  private readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly form = signal<AuditForm>({ ...EMPTY_AUDIT_FORM });
  /** The filters of the list on screen (and of the export links): they change on Search, not on every keystroke. */
  private readonly applied = signal<AuditFilters>({});
  protected readonly rows = signal<AuditEntry[]>([]);
  protected readonly cursor = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly formError = signal('');
  protected readonly retention = signal<AuditRetention | null>(null);
  private seq = 0;
  protected readonly retentionText = computed(() => {
    const r = this.retention();
    return r ? (r.days === 0 ? this.t('org.audit.adv.keptForever') : this.t('org.audit.adv.kept', { days: r.days })) : '';
  });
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
        this.form.set({ ...EMPTY_AUDIT_FORM }); this.applied.set({}); this.rows.set([]); this.cursor.set(null); this.retention.set(null);
        void this.load(false);
        firstValueFrom(this.api.auditRetention(id)).then((r) => { if (this.orgId() === id) this.retention.set(r); }, () => undefined);
      });
    });
  }

  protected set(key: keyof AuditForm, v: string) { this.form.update((f) => ({ ...f, [key]: v })); }

  protected apply() {
    const r = toFilters(this.form(), this.members());
    if ('error' in r) { this.formError.set(this.t('org.audit.adv.dateOrder')); return; }
    this.applied.set(r.filters);
    void this.load(false);
  }

  protected reset() { this.form.set({ ...EMPTY_AUDIT_FORM }); this.applied.set({}); this.formError.set(''); void this.load(false); }

  protected exportUrl(format: AuditExportFormat) { return this.api.auditExportUrl(this.orgId(), this.applied(), format); }

  private who(actor: string): string {
    const m = this.members().find((x) => actor === `user:${x.userId}`);
    return m ? m.email : actor.length > 20 ? actor.slice(0, 13) + '…' : actor;
  }

  /** Newer requests win: an answer that arrives after a later search is dropped. */
  protected async load(older: boolean): Promise<void> {
    const seq = ++this.seq;
    this.loading.set(true); this.formError.set('');
    try {
      const page = await firstValueFrom(this.api.auditSearch(this.orgId(), this.applied(), older ? this.cursor() ?? undefined : undefined));
      if (seq !== this.seq) return;
      this.rows.set(older ? [...this.rows(), ...page.items] : page.items); this.cursor.set(page.nextCursor);
    } catch (e) {
      if (seq !== this.seq) return;
      if (!older) { this.rows.set([]); this.cursor.set(null); }
      const status = (e as { status?: number }).status;
      this.formError.set(status === 404 ? this.t('org.audit.adv.unavailable') : status === 400 ? this.t('org.audit.adv.badFilter') : this.t('org.audit.adv.error'));
    } finally { if (seq === this.seq) this.loading.set(false); }
  }
}
