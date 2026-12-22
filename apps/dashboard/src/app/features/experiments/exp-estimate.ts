import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { ExperimentEstimate, ExperimentsApi } from '../../core/api-product';
import { I18n } from '../../core/i18n';
import { Button, Input } from '../../ui';
import { ExpForm, estimateRequest, parseBaseline } from './exp.model';

/** "Is your traffic enough?" in the creation dialog: recomputed as the flag, the goal or the effect changes. */
@Component({
  selector: 'st-exp-estimate',
  imports: [Button, Input],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="est stack" aria-labelledby="exp-est-title">
      <h3 id="exp-est-title">{{ t('exp.est.title') }}</h3>
      @if (!request()) {
        <p class="small muted">{{ t('exp.est.incomplete') }}</p>
      } @else if (failed()) {
        <p class="err small" role="alert">{{ t('exp.est.error') }}</p>
        <div><button st-button type="button" (click)="tries.set(tries() + 1)">{{ t('exp.retry') }}</button></div>
      } @else {
        <div class="stack out" role="status" [attr.aria-busy]="busy()">
          @if (result(); as r) {
            @if (r.measured !== null) {
              <p class="small">{{ r.days === 1 ? t('exp.est.rate.one', { rate: pct(r.measured) }) : t('exp.est.rate', { rate: pct(r.measured), days: r.days }) }}</p>
            }
            @if (r.perVariant) { <p class="key">{{ t('exp.est.perVariant', { n: i18n.number(r.perVariant) }) }}</p> }
            @if (r.daysNeeded && r.daysNeeded <= 365) { <p class="key">{{ duration(r.daysNeeded) }}</p> }
            @if (r.daysNeeded && r.daysNeeded > 365) { <p class="small warn">{{ t('exp.est.tooLong') }}</p> }
            @if (r.problem) { <p class="small">{{ t('exp.est.problem.' + r.problem) }}</p> }
            @if (tooShort(); as d) { <p class="small warn">{{ d === 1 ? t('exp.est.short.one', { n: i18n.number(r.daysNeeded!) }) : t('exp.est.short', { d, n: i18n.number(r.daysNeeded!) }) }}</p> }
            @if (r.targeted && r.daysNeeded) { <p class="small muted">{{ t('exp.est.targeted') }}</p> }
          }
          @if (busy()) { <p class="small muted">{{ t('exp.est.loading') }}</p> }
        </div>
      }
      @if (askRate()) {
        <st-input [label]="t('exp.est.baseline')" inputmode="decimal" [value]="form().baseline" [error]="baselineError()" (valueChange)="baselineChange.emit($event)" />
      }
    </section>
  `,
  styles: `
    .est { gap: var(--sp-2); padding: var(--sp-3); background: var(--surface-2); border: 1px solid var(--border); border-radius: var(--r-control); }
    .out { gap: var(--sp-2); }
    h3, p { margin: 0; }
    h3 { font-size: var(--fs-13); font-weight: 600; }
    .key { font-weight: 600; }
    .warn { color: var(--warning-text); }
    .err { color: var(--danger-text); }
  `,
})
export class ExpEstimate {
  readonly project = input.required<string>();
  readonly form = input.required<ExpForm>();
  readonly baselineChange = output<string>();
  private readonly api = inject(ExperimentsApi);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  protected readonly result = signal<ExperimentEstimate | null>(null);
  protected readonly busy = signal(false);
  protected readonly failed = signal(false);
  protected readonly tries = signal(0);
  /** A string, so that typing the name or the hypothesis asks nothing. */
  private readonly key = computed(() => { const r = estimateRequest(this.form()); return r ? JSON.stringify(r) : ''; });
  protected readonly request = computed(() => this.key() !== '');
  /** Without history the rate is typed by hand; the field then stays, so it is not pulled from under the cursor. */
  protected readonly askRate = computed(() => this.form().baseline !== '' || (this.request() && this.result()?.measured === null));
  protected readonly baselineError = computed(() => (parseBaseline(this.form().baseline) === null ? this.t('exp.err.baseline') : ''));
  /** The chosen duration, when it is shorter than what the traffic needs. */
  protected readonly tooShort = computed(() => {
    const chosen = Number(this.form().durationDays), need = this.result()?.daysNeeded;
    // Past a year no duration can be typed: another message says what to do then.
    return need && need <= 365 && Number.isInteger(chosen) && chosen >= 1 && chosen < need ? chosen : null;
  });

  constructor() {
    effect((onCleanup) => {
      const key = this.key(), project = this.project();
      this.tries();
      this.failed.set(false);
      this.busy.set(!!key);
      if (!key) { this.result.set(null); return; }
      let sub: { unsubscribe(): void } | undefined;
      const timer = setTimeout(() => {
        sub = this.api.estimate(project, JSON.parse(key)).subscribe({
          next: (r) => { this.result.set(r); this.busy.set(false); },
          error: () => { this.result.set(null); this.busy.set(false); this.failed.set(true); },
        });
      }, 400);
      // A newer question drops the older one, so a slow answer never overwrites a fresh one.
      onCleanup(() => { clearTimeout(timer); sub?.unsubscribe(); });
    });
  }

  protected pct(x: number): string { return `${this.i18n.number(x * 100, 2)}${this.i18n.pctSign()}`; }
  protected duration(days: number): string {
    return days === 1 ? this.t('exp.est.days.one') : this.t('exp.est.days', { n: days });
  }
}
