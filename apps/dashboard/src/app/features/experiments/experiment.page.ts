import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { Experiment, ExperimentAnalysis, ExperimentResults, ExperimentsApi } from '../../core/api-product';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { BackLink, Badge, Button, ConfirmSheet, DetailHead, EmptyState, Select, Sheet, Skeleton, Stat, Toasts } from '../../ui';
import { Gone } from '../analytics-shared/gone';
import { ExpCharts } from './exp-charts';
import { ExpRevenue } from './exp-revenue';
import { daysLeft, remaining, sampleProgress, sharedComparisons, thinVariants } from './exp.model';
import { statusTone } from './experiments.page';

@Component({
  selector: 'st-experiment-page',
  imports: [BackLink, Badge, Button, ConfirmSheet, DetailHead, EmptyState, ExpCharts, ExpRevenue, Gone, Select, Sheet, Skeleton, Stat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <st-back-link link="/experiments" [query]="filters.params()" [label]="t('exp.title')" />
      <st-skeleton [loading]="loading()" [lines]="8">
        @if (missing()) {
          <st-gone link="/experiments" [query]="filters.params()" />
        } @else if (failed() || !exp()) {
          <st-empty-state [title]="t('exp.loadError')"><button st-button type="button" (click)="load()">{{ t('exp.retry') }}</button></st-empty-state>
        } @else {
          @let e = exp()!;
          <div class="stack body">
          <st-detail-head>
            <h1>{{ e.name }}</h1>
            <div dh-actions>
              <button st-button type="button" (click)="refresh()" [loading]="refreshing()">{{ t('exp.refresh') }}</button>
              @if (e.status === 'draft' && canWrite()) { <button st-button variant="primary" type="button" [loading]="acting()" (click)="start()">{{ t('exp.start') }}</button> }
              @if (e.status === 'running') {
                <button st-button variant="danger" type="button" [disabled]="!isAdmin()" [title]="isAdmin() ? '' : t('exp.adminOnly')" (click)="stopping.set(true)">{{ t('exp.stop') }}</button>
              }
              @if (canDelete()) { <button st-button variant="danger" type="button" [loading]="acting()" (click)="del.set(true)">{{ t('exp.delete') }}</button> }
            </div>
            <p dh-meta>
              <st-badge [tone]="tone(e.status)">{{ t('exp.status.' + e.status) }}</st-badge>
              <span class="mono">{{ e.flag?.key ?? t('exp.flagDeleted') }}</span>
              @if (e.startedAt) { <span>{{ i18n.date(e.startedAt) }}</span> }
              @if (left() !== null && e.status === 'running') { <span>{{ left() === 1 ? t('exp.daysLeft.one') : t('exp.daysLeft', { n: left()! }) }}</span> }
            </p>
            @if (e.goal.hypothesis) { <p>{{ e.goal.hypothesis }}</p> }
          </st-detail-head>
          @if (e.status === 'running' && !isAdmin()) { <p class="notice small" role="status">{{ t('exp.adminOnly') }}</p> }
          @if (res(); as r) {
            @if (r.frozen) { <p class="notice small" role="status">{{ t('exp.frozen', { w: r.winner || t('exp.noWinner') }) }}@if (r.shipped) { {{ t('exp.shipped') }} }</p> }
            @if (r.analysis; as a) {
              @if (a.sampleRatio?.mismatch) { <p class="notice small warn" role="alert">{{ t('exp.mismatch', { split: split(a) }) }}</p> }
              <!-- one row of four tiles at KPI height: the two counts, the verdict, the sample still needed -->
              <div class="tiles">
                <section class="card tile"><st-stat [label]="t('exp.exposed')" [value]="exposed()" /></section>
                <section class="card tile"><st-stat [label]="t('exp.converted')" [value]="converted()" /></section>
                <section class="card tile"><span class="lbl">{{ t('exp.verdict') }}</span>
                  <strong class="verdict">{{ a.leader ? t('exp.leader', { v: a.leader }) : t('exp.undecided') }}</strong>
                  <span class="hint">{{ t('exp.chi', { p: (a.chiSquare.pValue < 0.0001 ? '' : '= ') + p(a.chiSquare.pValue) }) }}</span></section>
                <section class="card tile">
                  <span class="lbl">{{ t('exp.minSample') }}</span>
                  <span class="sample">
                    <strong class="big">{{ a.minSampleSizePerVariant ? i18n.number(a.minSampleSizePerVariant) : '-' }}</strong>
                    @if (progress() !== null) {
                      <span class="bar" role="progressbar" [attr.aria-valuenow]="progress()! * 100" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="t('exp.minSample')"><i [style.transform]="'scaleX(' + progress() + ')'"></i></span>
                    }
                  </span>
                  <span class="hint">{{ sampleText() }}</span>
                </section>
              </div>
              <section class="card stack">
                <div class="scroll"><table>
                  <caption class="sr-only">{{ t('exp.title') }}</caption>
                  <thead><tr>
                    <th scope="col">{{ t('exp.variant') }}</th><th scope="col" class="num">{{ t('exp.exposed') }}</th><th scope="col" class="num">{{ t('exp.converted') }}</th>
                    <th scope="col" class="num">{{ t('exp.rate') }}</th><th scope="col" class="num">{{ t('exp.lift') }}</th><th scope="col" class="num">{{ t('exp.ci', { n: level() }) }}</th>
                    <th scope="col" class="num">p</th><th scope="col">{{ t('exp.significant') }}</th><th scope="col" class="num">{{ t('exp.pbest') }}</th>
                  </tr></thead>
                  <tbody>
                    @for (v of a.variants; track v.variant) {
                      <tr>
                        <th scope="row" class="mono">{{ v.variant }} @if (v.variant === a.control) { <st-badge>{{ t('exp.control') }}</st-badge> }</th>
                        <td class="num">{{ i18n.number(v.exposed) }}</td><td class="num">{{ i18n.number(v.converted) }}</td><td class="num">{{ pct(v.rate) }}</td>
                        @if (v.frequentist; as f) {
                          <td class="num">{{ f.relativeLift === null ? '-' : (f.relativeLift > 0 ? '+' : '') + pct(f.relativeLift) }}</td>
                          <td class="num">[{{ pct(f.ci[0]) }}; {{ pct(f.ci[1]) }}]</td><td class="num">{{ p(f.pValue) }}</td>
                          <td><st-badge [tone]="f.significant ? 'success' : 'neutral'">{{ f.significant ? t('exp.yes') : t('exp.no') }}</st-badge></td>
                        } @else { <td class="num muted" colspan="3">-</td><td></td> }
                        <td class="num">{{ pct(v.bayesian.probBest, 1) }}</td>
                      </tr>
                    }
                  </tbody>
                </table></div>
                <!-- Phones: one small card per variant with the figures that decide (the counts are in the tiles above), instead of a table with seven hidden columns. -->
                <ul class="vcards">
                  @for (v of a.variants; track v.variant) {
                    <li>
                      <p class="vname"><span class="mono">{{ v.variant }}</span> @if (v.variant === a.control) { <st-badge>{{ t('exp.control') }}</st-badge> }
                        @if (v.frequentist?.significant) { <st-badge tone="success">{{ t('exp.significant') }}</st-badge> }</p>
                      <dl>
                        <div><dt>{{ t('exp.rate') }}</dt><dd class="num">{{ pct(v.rate) }}</dd></div>
                        <div><dt>{{ t('exp.pbest') }}</dt><dd class="num">{{ pct(v.bayesian.probBest, 1) }}</dd></div>
                        @if (v.frequentist; as f) {
                          <div><dt>{{ t('exp.lift') }}</dt><dd class="num">{{ f.relativeLift === null ? '-' : (f.relativeLift > 0 ? '+' : '') + pct(f.relativeLift) }}</dd></div>
                          <div><dt>p</dt><dd class="num">{{ p(f.pValue) }}</dd></div>
                          <div class="full"><dt>{{ t('exp.ci', { n: level() }) }}</dt><dd class="num">[{{ pct(f.ci[0]) }}; {{ pct(f.ci[1]) }}]</dd></div>
                        }
                      </dl>
                    </li>
                  }
                </ul>
                @if (compared(a); as n) { <p class="small muted">{{ t('exp.perComparison', { n, a: short(100 * a.alpha), p: i18n.number(+a.alphaPerComparison!.toFixed(4)) }) }}</p> }
                @if (thin(a); as v) { <p class="small muted">{{ t('exp.thin', { v }) }}</p> }
              </section>
              <section class="card"><st-exp-charts [a]="a" [level]="level()" /></section>
            } @else if (r.revenue; as money) {
              <st-exp-revenue [a]="money" />
            } @else {
              <st-empty-state [title]="t('exp.noResults')" [description]="e.flag && !e.startedAt ? t('exp.notStarted') : ''" />
            }
          } @else if (resFailed()) {
            <st-empty-state [title]="t('exp.resultsError')"><button st-button type="button" (click)="load(true)">{{ t('exp.retry') }}</button></st-empty-state>
          } @else { <st-skeleton [loading]="true" [lines]="6" /> }
          </div>
        }
      </st-skeleton>
    </div>

    <st-sheet [(open)]="stopping" [title]="t('exp.stopTitle')">
      <p>{{ t('exp.stopMsg') }}</p>
      <st-select [label]="t('exp.winner')" [options]="winnerOptions()" [(value)]="winner" />
      <p class="small muted">{{ winner() ? t('exp.shipHint', { v: winner(), f: exp()?.flag?.key ?? '' }) : t('exp.noShipHint') }}</p>
      <ng-container sheet-actions>
        <button st-button type="button" (click)="stopping.set(false)">{{ t('common.cancel') }}</button>
        <button st-button variant="danger" type="button" [loading]="acting()" (click)="confirmStop.set(true)">{{ t('exp.stop') }}</button>
      </ng-container>
    </st-sheet>
    <st-confirm-sheet [(open)]="confirmStop" [title]="t('exp.stopConfirm')" [message]="t('exp.stopFinal')" [danger]="true" [confirmLabel]="t('exp.stop')"
      [requireText]="exp()?.flag?.environment === 'prod' && winner() ? exp()!.flag!.key : ''" (confirmed)="stop()" />
    <st-confirm-sheet [(open)]="del" [title]="t('exp.deleteTitle')" [message]="t('exp.deleteMsg', { name: exp()?.name ?? '' })" [danger]="true" [confirmLabel]="t('exp.delete')" (confirmed)="remove()" />
  `,
  styles: `
    .body { gap: var(--sp-5); }
    /* the sample tile is wider so its hint stays on one line and the row keeps KPI height */
    .tiles { display: grid; gap: var(--sp-4); grid-template-columns: repeat(3, minmax(0, 1fr)) minmax(0, 1.5fr); }
    @media (max-width: 1100px) { .tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    /* phones: the two counts side by side, the verdict and the sample on full rows */
    @media (max-width: 420px) { .tiles > :nth-child(n+3) { grid-column: 1 / -1; } }
    /* same box as the overview KPI tiles, so the row keeps stat height */
    .card.tile { display: grid; gap: var(--sp-1); align-content: start; min-height: 90px; padding: 12px var(--sp-4) 13px; }
    .lbl { font-size: var(--fs-13); line-height: var(--lh-13); font-weight: 500; color: var(--text-2); }
    .big { font-size: 1.625rem; line-height: 1.1; letter-spacing: -0.025em; font-weight: 650; font-variant-numeric: tabular-nums; }
    /* the number and its progress bar share one line to keep the tile short */
    .sample { display: flex; align-items: center; gap: var(--sp-3); min-width: 0; }
    .sample .bar { flex: 1; margin: 0; }
    .verdict { font-size: var(--fs-17); line-height: var(--lh-17); letter-spacing: var(--track-17); font-weight: 650; overflow-wrap: anywhere; }
    .hint { font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); color: var(--text-2); }
    .bar { margin-block: var(--sp-1); }
    .mono { font-family: var(--font-mono); font-size: var(--fs-13); }
    .notice { padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); }
    .warn { color: var(--warning-text); }
    /* Scroll hint, as in st-table: a shadow on the edge that hides columns (covers move with the content, shadows stay). */
    .scroll { --cover: var(--surface); overflow-x: auto;
      background:
        linear-gradient(to right, var(--cover) 40%, transparent) left / 2.5rem 100% no-repeat local,
        linear-gradient(to left, var(--cover) 40%, transparent) right / 2.5rem 100% no-repeat local,
        radial-gradient(farthest-side at 0 50%, var(--sh-c), transparent) left / 0.75rem 100% no-repeat scroll,
        radial-gradient(farthest-side at 100% 50%, var(--sh-c), transparent) right / 0.75rem 100% no-repeat scroll; }
    table { width: 100%; border-collapse: collapse; font-size: var(--fs-13); }
    /* header labels may take two lines ("Utilisateurs / exposés"); the figures never wrap */
    th, td { padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; } th[scope=col] { color: var(--text-2); font-weight: 560; white-space: normal; vertical-align: bottom; }
    .vcards { display: none; list-style: none; margin: 0; padding: 0; }
    @media (max-width: 640px) {
      .scroll { display: none; }
      .vcards { display: grid; gap: var(--sp-3); }
      .vcards li { display: grid; gap: var(--sp-2); padding-bottom: var(--sp-3); border-bottom: 1px solid var(--border); }
      .vcards li:last-child { padding-bottom: 0; border-bottom: 0; }
      .vname { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); margin: 0; font-weight: 600; }
      .vcards dl { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2) var(--sp-4); margin: 0; }
      .vcards dl .full { grid-column: 1 / -1; }
      .vcards dt { font-size: var(--fs-12); line-height: var(--lh-12); color: var(--text-2); } .vcards dd { margin: 0; text-align: left; font-size: var(--fs-15); font-weight: 600; }
    }
    tr:last-child > * { border-bottom: 0; } .num { text-align: right; font-variant-numeric: tabular-nums; }
    .bar { display: block; height: 6px; border-radius: 3px; background: var(--surface-2); overflow: hidden; }
    .bar i { display: block; height: 100%; background: var(--primary); transform-origin: left; transition: transform var(--dur-standard) var(--ease); }
  `,
})
export class ExperimentPage {
  readonly id = input.required<string>();
  protected readonly filters = inject(GlobalFilters);
  private readonly ws = inject(Workspace);
  private readonly api = inject(ExperimentsApi);
  private readonly router = inject(Router);
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly tone = statusTone;
  protected readonly exp = signal<Experiment | null>(null);
  protected readonly res = signal<ExperimentResults | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  /** The experiment does not exist (any more). */
  protected readonly missing = signal(false);
  /** The results alone failed: the experiment stays on screen, and can be stopped. */
  protected readonly resFailed = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly acting = signal(false);
  protected readonly stopping = signal(false);
  protected readonly confirmStop = signal(false);
  protected readonly del = signal(false);
  protected readonly winner = signal('');
  /** Stopping needs an admin, starting a member; both need manage_experiments (a custom role can take it away). */
  protected readonly isAdmin = computed(() => this.ws.isAdmin() && this.ws.can('manage_experiments'));
  protected readonly canWrite = computed(() => this.ws.can('manage_experiments'));
  /** Same rule as the server: a running experiment is stopped first, unless its flag is gone. */
  protected readonly canDelete = computed(() => { const e = this.exp(); return !!e && this.canWrite() && (e.status !== 'running' || !e.flag); });
  /** Confidence level of the intervals: 95 %, more when several variants share the threshold. */
  protected readonly level = computed(() => { const a = this.res()?.analysis; return this.short(100 * (1 - (a?.alphaPerComparison ?? a?.alpha ?? 0.05))); });
  protected readonly exposed = computed(() => this.res()?.analysis?.variants.reduce((n, v) => n + v.exposed, 0) ?? 0);
  protected readonly converted = computed(() => this.res()?.analysis?.variants.reduce((n, v) => n + v.converted, 0) ?? 0);
  protected readonly progress = computed(() => { const a = this.res()?.analysis; return a ? sampleProgress(a) : null; });
  protected readonly left = computed(() => daysLeft(this.exp()?.startedAt ?? null, this.exp()?.goal.durationDays));
  /** In words: enough people, or how many are missing and about how long that takes. */
  protected readonly sampleText = computed(() => {
    const r = this.res(), a = r?.analysis;
    if (!a) return '';
    if (a.sampleSizeReached) return this.t('exp.sampleOk');
    const left = remaining(a, r.from, r.to);
    if (!left) return this.t(a.variants.find((v) => v.variant === a.control)?.converted ? 'exp.sample.tooHigh' : 'exp.sample.noConversion');
    if (!left.missing) return this.t('exp.sampleWait');
    const n = this.i18n.number(left.missing);
    if (r.status === 'stopped') return left.missing === 1 ? this.t('exp.sample.stopped.one') : this.t('exp.sample.stopped', { n });
    const people = left.missing === 1 ? this.t('exp.sample.missing.one') : this.t('exp.sample.missing', { n });
    const days = left.days;
    const when = days === null ? this.t('exp.sample.later') : days > 365 ? this.t('exp.est.overYear') : days === 1 ? this.t('exp.est.days.one') : this.t('exp.est.days', { n: days });
    return `${people} ${when}`;
  });
  protected readonly winnerOptions = computed(() => [{ value: '', label: this.t('exp.noWinner') }, ...(this.res()?.analysis?.variants ?? this.res()?.revenue?.variants ?? []).map((v) => ({ value: v.variant, label: v.variant }))]);

  constructor() {
    effect(() => {
      this.id();
      // Another experiment: nothing of the previous one (chosen winner, open stop dialog) may carry over to it, a winner would be shipped on the wrong one.
      untracked(() => { this.winner.set(''); this.stopping.set(false); this.confirmStop.set(false); this.del.set(false); this.exp.set(null); this.res.set(null); this.resFailed.set(false); });
      if (this.filters.value().project) untracked(() => void this.load());
    });
  }

  protected pct(x: number, d = 2): string { return `${this.i18n.number(x * 100, d)}${this.i18n.pctSign()}`; }

  /** One decimal, and none when it is zero: 95, 97.5. */
  protected short(x: number): string { return this.i18n.number(+x.toFixed(1)); }
  protected p(x: number): string { return x < 0.0001 ? `< ${this.i18n.number(0.0001, 4)}` : this.i18n.number(x, 4); }
  protected readonly compared = sharedComparisons;
  protected readonly thin = (a: ExperimentAnalysis): string => thinVariants(a).join(', ');
  /** "control 65 % (50 %)": the share each variant got, and the one its weight asks for. */
  protected split(a: ExperimentAnalysis): string {
    const n = this.exposed(), want = a.sampleRatio?.expected ?? {};
    return a.variants.map((v) => `${v.variant} ${this.short((100 * v.exposed) / n)}${this.i18n.pctSign()} (${this.short(100 * (want[v.variant] ?? 0))}${this.i18n.pctSign()})`).join(', ');
  }

  /** Bumped on every load: an answer for an experiment that is no longer on screen is dropped. */
  private gen = 0;

  /** `quiet`: a reload after an action keeps the page on screen (no skeleton, no error screen: the toast says it) instead of redrawing it. */
  protected async load(quiet = false): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p) return;
    const gen = ++this.gen;
    if (!quiet) { this.loading.set(true); this.failed.set(false); this.missing.set(false); }
    try {
      const list = await firstValueFrom(this.api.list(p));
      if (gen !== this.gen) return;
      const exp = list.find((e) => e.id === id) ?? null;
      this.exp.set(exp); this.missing.set(!exp); this.failed.set(false);
    } catch { if (gen === this.gen) { if (quiet) this.toasts.show(this.t('exp.loadError'), 'error'); else this.failed.set(true); } } finally { if (gen === this.gen) this.loading.set(false); }
    if (gen !== this.gen || !this.exp()) return;
    // On their own: results that take long, or fail, must hide neither the experiment nor its Stop button.
    if (this.resFailed()) { this.res.set(null); this.resFailed.set(false); }
    try { const res = await firstValueFrom(this.api.results(p, id)); if (gen === this.gen) this.res.set(res); }
    catch { if (gen === this.gen) { this.res.set(null); this.resFailed.set(true); } }
  }

  protected async refresh(): Promise<void> {
    const p = this.filters.value().project, id = this.id(), gen = this.gen;
    if (!p) return;
    this.refreshing.set(true);
    try { const r = await firstValueFrom(this.api.results(p, id)); if (gen === this.gen) { this.res.set(r); this.resFailed.set(false); } } catch { this.toasts.show(this.t('exp.loadError'), 'error'); } finally { this.refreshing.set(false); }
  }

  protected async start(): Promise<void> { const p = this.filters.value().project!, id = this.id(); await this.act(() => this.api.start(p, id), 'exp.started'); }
  protected async stop(): Promise<void> {
    const p = this.filters.value().project!, id = this.id(), winner = this.winner() || undefined;
    const ok = await this.act(() => this.api.stop(p, id, winner), 'exp.stopped');
    // Closed once the experiment is stopped; left open on a failure, so the choice of winner can be retried. Not touched if another experiment is on screen.
    if (ok && this.id() === id) { this.stopping.set(false); this.confirmStop.set(false); }
  }

  protected async remove(): Promise<void> {
    const p = this.filters.value().project!, id = this.id();
    this.acting.set(true);
    try {
      await firstValueFrom(this.api.remove(p, id));
      this.toasts.show(this.t('exp.deleted'), 'success');
      if (this.id() === id) await this.router.navigate(['/experiments'], { queryParams: this.filters.params() });
    } catch { this.toasts.show(this.t('exp.actionFailed'), 'error'); } finally { this.acting.set(false); }
  }

  private async act(call: () => import('rxjs').Observable<Experiment>, done: string): Promise<boolean> {
    this.acting.set(true);
    try { await firstValueFrom(call()); this.toasts.show(this.t(done), 'success'); await this.load(true); return true; }
    catch { this.toasts.show(this.t('exp.actionFailed'), 'error'); return false; } finally { this.acting.set(false); }
  }
}
