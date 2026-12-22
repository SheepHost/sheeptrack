import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Download } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { ConsentApi, ConsentLogQuery, ConsentLogRow, ConsentState } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { Badge, Button, Column, EmptyState, Icon, Input, Select, Stat, Table, Toasts } from '../../ui';
import { dayBound } from '../../core/forms';
import { acceptanceStats, offered } from './consent.model';

/** Consent journal (append-only proof, FR-CMP-05): filters, CSV export (same filters) and acceptance indicators. */
@Component({
  selector: 'st-consent-log',
  imports: [Badge, Button, EmptyState, Icon, Input, Select, Stat, Table],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card stack">
      <h2>{{ t('consent.stats.title') }}</h2>
      @if (stats().decisions) {
        <p class="small muted">{{ t('consent.stats.basis', { n: stats().decisions }) }}</p>
        <div class="grid-cards">
          <st-stat [label]="t('consent.stats.decisions')" [value]="stats().decisions" />
          <st-stat [label]="t('consent.stats.acceptAll')" [value]="stats().acceptAll" />
          <st-stat [label]="t('consent.stats.refuseAll')" [value]="stats().refuseAll" />
        </div>
        <ul class="cats">
          @for (c of stats().categories; track c.key) {
            <li><span>{{ t('consent.cat.' + c.key) }}</span>
              <span class="bar" role="img" [attr.aria-label]="pct(c.rate)"><i [style.transform]="'scaleX(' + c.rate + ')'"></i></span>
              <span class="num small">{{ pct(c.rate) }} <span class="muted">({{ c.accepted }} / {{ c.refused }})</span></span></li>
          }
        </ul>
      } @else { <p class="muted small">{{ t('consent.stats.none') }}</p> }
    </section>

    <section class="stack">
      <div class="row filters" role="search">
        <st-input type="date" [label]="t('consent.log.from')" [(value)]="from" />
        <st-input type="date" [label]="t('consent.log.to')" [(value)]="to" />
        <st-select [label]="t('consent.log.source')" [options]="sources()" [(value)]="source" />
        <st-input [label]="t('consent.log.country')" placeholder="FR" [error]="countryError() ? t('consent.log.countryError') : ''" [(value)]="country" />
        <st-input [label]="t('consent.log.version')" inputmode="numeric" [(value)]="version" />
        <st-input [label]="t('consent.log.visitor')" [(value)]="visitor" />
        <div class="row go">
          <button st-button type="button" variant="primary" (click)="load(true)">{{ t('consent.log.apply') }}</button>
          @if (canExport()) { <button st-button type="button" [loading]="exporting()" (click)="exportCsv()"><st-icon [icon]="dl" [size]="16" /> {{ t('table.export') }}</button> }
        </div>
      </div>
      @if (failed()) {
        <st-empty-state [title]="t('consent.loadError')"><button st-button type="button" (click)="load(true)">{{ t('consent.retry') }}</button></st-empty-state>
      } @else {
        <st-table [columns]="columns()" [rows]="items()" [loading]="loading()" [caption]="t('consent.log.title')" [emptyTitle]="t('consent.log.empty')" [emptyText]="t('consent.log.emptyText')" [stack]="true">
          <ng-template #stCell let-row let-col="col">
            @switch (col.key) {
              @case ('ts') { <span class="small">{{ i18n.date(row.ts) }}</span> }
              @case ('consentId') { <!-- in full: these ids start with their date, so the first characters are the same for many visitors, and the filter wants all of them --><code class="small">{{ row.consentId }}</code> }
              @case ('choices') { <span class="choices">@for (k of offered(row); track k) { <st-badge [tone]="row.choices[k] ? 'success' : 'neutral'">{{ t('consent.cat.' + k) }}{{ t('consent.log.is') }}{{ t(row.choices[k] ? 'consent.log.yes' : 'consent.log.no') }}</st-badge> }</span> }
              @case ('source') { <span class="small">{{ sourceLabel(row.source) }}</span> }
              @default { <span class="small">{{ row[col.key] ?? '-' }}</span> }
            }
          </ng-template>
        </st-table>
        @if (next()) { <div><button st-button type="button" [loading]="more()" (click)="load(false)">{{ t('consent.log.more') }}</button></div> }
      }
    </section>
  `,
  styles: `
    :host { display: grid; gap: var(--sp-5); }
    .filters { align-items: start; } /* an error under a field does not move the others */
    .filters .go { flex: 1 0 100%; }
    .choices { display: flex; flex-wrap: wrap; gap: var(--sp-1); }
    .filters > * { flex: 1 1 130px; min-width: 0; }
    .cats { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--sp-2); }
    .cats li { display: grid; grid-template-columns: minmax(110px, 1fr) 2fr minmax(120px, 1fr); gap: var(--sp-3); align-items: center; }
    .bar { display: block; height: 8px; border-radius: 4px; background: var(--surface-2); overflow: hidden; }
    .bar i { display: block; height: 100%; background: var(--primary); transform-origin: left; transition: transform var(--dur-standard) var(--ease); }
    code { font-family: var(--font-mono); overflow-wrap: anywhere; }
    @media (max-width: 720px) { .cats li { grid-template-columns: 1fr; gap: var(--sp-1); } }
  `,
})
export class ConsentLog {
  readonly projectId = input.required<string>();
  /** The CSV export needs export_data, which a custom role can take away. */
  readonly canExport = input(true);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  private readonly api = inject(ConsentApi);
  private readonly toasts = inject(Toasts);
  protected readonly dl = Download;
  private readonly versions = signal<ConsentState['versions']>([]);
  protected readonly offered = (r: ConsentLogRow): string[] => offered(r, this.versions());
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly source = signal('');
  protected readonly country = signal('');
  protected readonly version = signal('');
  protected readonly visitor = signal('');
  protected readonly items = signal<ConsentLogRow[]>([]);
  protected readonly next = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly more = signal(false);
  protected readonly failed = signal(false);
  protected readonly exporting = signal(false);
  protected readonly stats = computed(() => acceptanceStats(this.items(), this.versions()));
  protected readonly sources = computed(() => ['', 'banner', 'api', 'sheet', 'withdraw'].map((v) => ({ value: v, label: v ? this.sourceLabel(v) : this.t('consent.log.any') })));
  protected readonly columns = computed<Column[]>(() => ['ts', 'consentId', 'policyVersion', 'source', 'country', 'choices'].map((key) => ({ key, label: this.t('consent.log.col.' + key) })));

  constructor() { effect(() => { this.projectId(); untracked(() => void this.load(true)); }); }

  protected readonly countryError = signal(false);
  protected sourceLabel(s: string): string { const k = 'consent.log.src.' + s, v = this.t(k); return v === k ? s : v; }
  protected pct(x: number): string { return `${this.i18n.number(x * 100, 0)}${this.i18n.pctSign()}`; }

  private query(): ConsentLogQuery {
    const v = Number(this.version());
    return {
      from: dayBound(this.from(), '00:00:00.000'), to: dayBound(this.to(), '23:59:59.999'),
      source: this.source() || undefined, country: this.country().trim() || undefined, consentId: this.visitor().trim() || undefined,
      policyVersion: this.version().trim() && Number.isInteger(v) ? v : undefined,
    };
  }

  private gen = 0;

  protected async load(reset: boolean): Promise<void> {
    this.countryError.set(!/^([a-z]{2})?$/i.test(this.country().trim()));
    if (this.countryError()) return;
    // A project switch (or a new filter) starts a new generation: an answer for the previous one is dropped, never shown.
    const gen = reset ? ++this.gen : this.gen;
    (reset ? this.loading : this.more).set(true); this.failed.set(false);
    try {
      // The banner versions say which categories each visitor was offered; without them the entries speak for themselves.
      if (reset) void firstValueFrom(this.api.get(this.projectId())).then((s) => { if (gen === this.gen) this.versions.set(s.versions); }, () => undefined);
      const r = await firstValueFrom(this.api.logs(this.projectId(), { ...this.query(), limit: 100, cursor: reset ? undefined : this.next() ?? undefined }));
      if (gen !== this.gen) return;
      this.items.update((l) => (reset ? r.items : [...l, ...r.items])); this.next.set(r.nextCursor);
    } catch { if (gen === this.gen) this.failed.set(true); } finally { if (gen === this.gen) { this.loading.set(false); this.more.set(false); } }
  }

  protected async exportCsv(): Promise<void> {
    this.exporting.set(true);
    try {
      const url = URL.createObjectURL(await firstValueFrom(this.api.exportCsv(this.projectId(), this.query())));
      Object.assign(document.createElement('a'), { href: url, download: 'consent-log.csv' }).click();
      URL.revokeObjectURL(url);
    } catch { this.toasts.show(this.t('consent.exportFailed'), 'error'); } finally { this.exporting.set(false); }
  }
}
