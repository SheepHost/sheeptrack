import { ChangeDetectionStrategy, Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { ChevronLeft } from 'lucide-angular';
import { firstValueFrom } from 'rxjs';
import { Experiment, ExperimentResults, ExperimentsApi } from '../../core/api-product';
import { GlobalFilters } from '../../core/filters';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';
import { Badge, Button, ConfirmSheet, EmptyState, Icon, Select, Sheet, Skeleton, Stat, Toasts } from '../../ui';
import { ExpCharts } from './exp-charts';
import { daysLeft, sampleProgress } from './exp.model';
import { statusTone } from './experiments.page';

@Component({
  selector: 'st-experiment-page',
  imports: [RouterLink, Badge, Button, ConfirmSheet, EmptyState, ExpCharts, Icon, Select, Sheet, Skeleton, Stat],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <a class="back small" routerLink="/experiments" [queryParams]="filters.params()"><st-icon [icon]="backIcon" [size]="16" /> {{ t('exp.title') }}</a>
      <st-skeleton [loading]="loading()" [lines]="8">
        @if (failed() || !exp()) {
          <st-empty-state [title]="t('exp.loadError')"><button st-button type="button" (click)="load()">{{ t('exp.retry') }}</button></st-empty-state>
        } @else {
          @let e = exp()!;
          <div class="page-head">
            <div class="stack">
              <h1>{{ e.name }}</h1>
              <div class="row">
                <st-badge [tone]="tone(e.status)">{{ t('exp.status.' + e.status) }}</st-badge>
                <span class="mono small">{{ e.flag?.key ?? t('exp.flagDeleted') }}</span>
                @if (e.startedAt) { <span class="small muted">{{ i18n.date(e.startedAt) }}</span> }
                @if (left() !== null && e.status === 'running') { <span class="small muted">{{ t('exp.daysLeft', { n: left()! }) }}</span> }
              </div>
              @if (e.goal.hypothesis) { <p class="small muted">{{ e.goal.hypothesis }}</p> }
            </div>
            <div class="row">
              <button st-button type="button" (click)="refresh()" [loading]="refreshing()">{{ t('exp.refresh') }}</button>
              @if (e.status === 'draft' && canWrite()) { <button st-button variant="primary" type="button" [loading]="acting()" (click)="start()">{{ t('exp.start') }}</button> }
              @if (e.status === 'running') {
                <button st-button variant="danger" type="button" [disabled]="!isAdmin()" [title]="isAdmin() ? '' : t('exp.adminOnly')" (click)="stopping.set(true)">{{ t('exp.stop') }}</button>
              }
            </div>
          </div>
          @if (e.status === 'running' && !isAdmin()) { <p class="notice small" role="status">{{ t('exp.adminOnly') }}</p> }
          @if (res(); as r) {
            @if (r.frozen) { <p class="notice small" role="status">{{ t('exp.frozen', { w: r.winner || t('exp.noWinner') }) }}@if (r.shipped) { {{ t('exp.shipped') }} }</p> }
            @if (r.analysis; as a) {
              <div class="grid-cards">
                <section class="card"><st-stat [label]="t('exp.exposed')" [value]="exposed()" /></section>
                <section class="card"><st-stat [label]="t('exp.converted')" [value]="converted()" /></section>
                <section class="card stack">
                  <span class="small muted">{{ t('exp.minSample') }}</span>
                  <strong class="num">{{ a.minSampleSizePerVariant ? i18n.number(a.minSampleSizePerVariant) : '-' }}</strong>
                  @if (progress() !== null) {
                    <span class="bar" role="progressbar" [attr.aria-valuenow]="progress()! * 100" aria-valuemin="0" aria-valuemax="100" [attr.aria-label]="t('exp.minSample')"><i [style.transform]="'scaleX(' + progress() + ')'"></i></span>
                  }
                  <span class="small muted">{{ a.sampleSizeReached ? t('exp.sampleOk') : t('exp.sampleWait') }}</span>
                </section>
                <section class="card stack"><span class="small muted">{{ t('exp.verdict') }}</span>
                  <strong>{{ a.leader ? t('exp.leader', { v: a.leader }) : t('exp.undecided') }}</strong>
                  <span class="small muted">{{ t('exp.chi', { p: i18n.number(a.chiSquare.pValue, 4) }) }}</span></section>
              </div>
              <section class="card stack">
                <div class="scroll"><table>
                  <caption class="sr-only">{{ t('exp.title') }}</caption>
                  <thead><tr>
                    <th scope="col">{{ t('exp.variant') }}</th><th scope="col" class="num">{{ t('exp.exposed') }}</th><th scope="col" class="num">{{ t('exp.converted') }}</th>
                    <th scope="col" class="num">{{ t('exp.rate') }}</th><th scope="col" class="num">{{ t('exp.lift') }}</th><th scope="col" class="num">{{ t('exp.ci') }}</th>
                    <th scope="col" class="num">p</th><th scope="col">{{ t('exp.significant') }}</th><th scope="col" class="num">{{ t('exp.pbest') }}</th>
                  </tr></thead>
                  <tbody>
                    @for (v of a.variants; track v.variant) {
                      <tr>
                        <th scope="row" class="mono">{{ v.variant }} @if (v.variant === a.control) { <st-badge>{{ t('exp.control') }}</st-badge> }</th>
                        <td class="num">{{ i18n.number(v.exposed) }}</td><td class="num">{{ i18n.number(v.converted) }}</td><td class="num">{{ pct(v.rate) }}</td>
                        @if (v.frequentist; as f) {
                          <td class="num">{{ f.relativeLift === null ? '-' : (f.relativeLift > 0 ? '+' : '') + pct(f.relativeLift) }}</td>
                          <td class="num">[{{ pct(f.ci[0]) }}; {{ pct(f.ci[1]) }}]</td><td class="num">{{ i18n.number(f.pValue, 4) }}</td>
                          <td><st-badge [tone]="f.significant ? 'success' : 'neutral'">{{ f.significant ? t('exp.yes') : t('exp.no') }}</st-badge></td>
                        } @else { <td class="num muted" colspan="3">-</td><td></td> }
                        <td class="num">{{ pct(v.bayesian.probBest, 1) }}</td>
                      </tr>
                    }
                  </tbody>
                </table></div>
              </section>
              <section class="card"><st-exp-charts [a]="a" /></section>
            } @else {
              <st-empty-state [title]="t('exp.noResults')" [description]="e.flag && !e.startedAt ? t('exp.notStarted') : ''" />
            }
          }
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
  `,
  styles: `
    .back { display: inline-flex; align-items: center; gap: var(--sp-1); width: fit-content; text-decoration: none; }
    .notice { padding: var(--sp-3); border-radius: var(--r-control); background: var(--surface-2); border: 1px solid var(--border); }
    .scroll { overflow-x: auto; } table { width: 100%; border-collapse: collapse; font-size: var(--fs-13); }
    th, td { padding: var(--sp-2) var(--sp-3); border-bottom: 1px solid var(--border); text-align: left; white-space: nowrap; } th[scope=col] { color: var(--text-2); font-weight: 560; }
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
  private readonly toasts = inject(Toasts);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly backIcon = ChevronLeft;
  protected readonly tone = statusTone;
  protected readonly exp = signal<Experiment | null>(null);
  protected readonly res = signal<ExperimentResults | null>(null);
  protected readonly loading = signal(true);
  protected readonly failed = signal(false);
  protected readonly refreshing = signal(false);
  protected readonly acting = signal(false);
  protected readonly stopping = signal(false);
  protected readonly confirmStop = signal(false);
  protected readonly winner = signal('');
  protected readonly isAdmin = this.ws.isAdmin;
  protected readonly canWrite = this.ws.canWrite;
  protected readonly exposed = computed(() => this.res()?.analysis?.variants.reduce((n, v) => n + v.exposed, 0) ?? 0);
  protected readonly converted = computed(() => this.res()?.analysis?.variants.reduce((n, v) => n + v.converted, 0) ?? 0);
  protected readonly progress = computed(() => { const a = this.res()?.analysis; return a ? sampleProgress(a) : null; });
  protected readonly left = computed(() => daysLeft(this.exp()?.startedAt ?? null, this.exp()?.goal.durationDays));
  protected readonly winnerOptions = computed(() => [{ value: '', label: this.t('exp.noWinner') }, ...(this.res()?.analysis?.variants ?? []).map((v) => ({ value: v.variant, label: v.variant }))]);

  constructor() {
    effect(() => {
      this.id();
      // Another experiment: nothing of the previous one (chosen winner, open stop dialog) may carry over to it, a winner would be shipped on the wrong one.
      untracked(() => { this.winner.set(''); this.stopping.set(false); this.confirmStop.set(false); this.exp.set(null); this.res.set(null); });
      if (this.filters.value().project) untracked(() => void this.load());
    });
  }

  protected pct(x: number, d = 2): string { return `${this.i18n.number(x * 100, d)} %`; }

  /** Bumped on every load: an answer for an experiment that is no longer on screen is dropped. */
  private gen = 0;

  /** `quiet`: a reload after an action keeps the page on screen (no skeleton, no error screen: the toast says it) instead of redrawing it. */
  protected async load(quiet = false): Promise<void> {
    const p = this.filters.value().project, id = this.id();
    if (!p) return;
    const gen = ++this.gen;
    if (!quiet) { this.loading.set(true); this.failed.set(false); }
    try {
      const list = await firstValueFrom(this.api.list(p));
      if (gen !== this.gen) return;
      const exp = list.find((e) => e.id === id) ?? null;
      const res = await firstValueFrom(this.api.results(p, id));
      if (gen !== this.gen) return;
      this.exp.set(exp); this.res.set(res); this.failed.set(false);
    } catch { if (gen === this.gen) { if (quiet) this.toasts.show(this.t('exp.loadError'), 'error'); else this.failed.set(true); } } finally { if (gen === this.gen) this.loading.set(false); }
  }

  protected async refresh(): Promise<void> {
    const p = this.filters.value().project, id = this.id(), gen = this.gen;
    if (!p) return;
    this.refreshing.set(true);
    try { const r = await firstValueFrom(this.api.results(p, id)); if (gen === this.gen) this.res.set(r); } catch { this.toasts.show(this.t('exp.loadError'), 'error'); } finally { this.refreshing.set(false); }
  }

  protected async start(): Promise<void> { const p = this.filters.value().project!, id = this.id(); await this.act(() => this.api.start(p, id), 'exp.started'); }
  protected async stop(): Promise<void> {
    const p = this.filters.value().project!, id = this.id(), winner = this.winner() || undefined;
    const ok = await this.act(() => this.api.stop(p, id, winner), 'exp.stopped');
    // Closed once the experiment is stopped; left open on a failure, so the choice of winner can be retried. Not touched if another experiment is on screen.
    if (ok && this.id() === id) { this.stopping.set(false); this.confirmStop.set(false); }
  }

  private async act(call: () => import('rxjs').Observable<Experiment>, done: string): Promise<boolean> {
    this.acting.set(true);
    try { await firstValueFrom(call()); this.toasts.show(this.t(done), 'success'); await this.load(true); return true; }
    catch { this.toasts.show(this.t('exp.actionFailed'), 'error'); return false; } finally { this.acting.set(false); }
  }
}
