import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';

/**
 * KPI figure: small label, big tabular number, delta line. It has no surface of its own: the parent (`.card`, the overview's `.tile`) is the tile.
 * Inside a pressed toggle (`[aria-pressed='true']`, the metric the chart plots) the label turns accent. Red is kept for `alert` (an error
 * metric that needs attention); deltas stay neutral and carry their sign, never colour alone.
 * The number counts up over 400ms on first appearance only (tabular figures keep the width stable).
 */
@Component({
  selector: 'st-stat',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="label">{{ label() }}</span>
    <span class="value num" [class.alert]="alert()" aria-hidden="true">{{ shown() }}{{ suffix() }}</span>
    <span class="sr-only">{{ label() }}: {{ final() }}{{ suffix() }}</span>
    @if (rounded(); as d) {
      <!-- written out, never colour alone: "+8% vs prev. period" -->
      <span class="delta num" [class.up]="d > 0 !== invert()" [class.down]="d > 0 === invert()"><b>{{ d > 0 ? '+' : '' }}{{ d }}{{ i18n.pctSign() }}</b> {{ deltaLabel() || t('stat.vsPrev') }}</span>
    } @else if (rounded() === 0) {
      <span class="delta flat">{{ t('stat.stable') }}</span>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-1); align-content: start; min-width: 0; }
    .label { font-size: var(--fs-13); line-height: var(--lh-13); letter-spacing: var(--track-13); font-weight: 500; color: var(--text-2); }
    /* about 26px: between --fs-22 and --fs-28, the KPI size of the reference mock */
    .value { font-size: 1.625rem; line-height: 1.1; letter-spacing: -0.025em; font-weight: 650; font-variant-numeric: tabular-nums; }
    .value.alert { color: var(--danger-text); }
    .delta { justify-self: start; font-size: var(--fs-12); line-height: var(--lh-12); letter-spacing: var(--track-12); font-weight: 500; color: var(--text-2); }
    .delta b { font-weight: 650; color: var(--text); }
    :host-context([aria-pressed='true']) .label { color: var(--primary-text); font-weight: 600; }
  `,
})
export class Stat {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly suffix = input('');
  /** Change against the previous period, in percent. null: no comparison (no delta line at all); rounding to 0 reads "stable". */
  readonly delta = input<number | null>(null);
  /** What the delta compares with; "vs prev. period" by default. */
  readonly deltaLabel = input('');
  /** More is worse (errors): an increase reads as bad, not good (sets the `up` / `down` classes). */
  readonly invert = input(false);
  /** The metric needs attention (errors above normal): the number turns red. The only red on a KPI. */
  readonly alert = input(false);
  protected readonly i18n = inject(I18n);
  protected readonly t = this.i18n.t;
  /** Whole percent; -0 becomes 0 ("stable"), and a value that is not a finite number shows no delta. */
  protected readonly rounded = computed(() => { const d = this.delta(); return d === null || !Number.isFinite(d) ? null : Math.round(d) || 0; });
  private readonly settings = inject(Settings);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly shown = signal('0');
  protected readonly final = signal('0');
  private played = false;
  /** Identifies the running count-up: a newer value cancels the older animation, which would otherwise finish on its stale number. */
  private run = 0;

  constructor() {
    effect(() => {
      const v = this.value();
      untracked(() => {
        const mine = ++this.run;
        const dg = Number.isInteger(v) ? 0 : 1;
        this.final.set(this.i18n.number(v, dg));
        if (this.played || this.settings.reducedMotion() || typeof requestAnimationFrame !== 'function' || document.hidden) { this.played = true; this.shown.set(this.final()); return; }
        this.played = true;
        const t0 = performance.now(), D = 400;
        const tick = (now: number) => {
          // rAF timestamps can precede performance.now() on the first frame: clamp, or the value flashes negative
          const p = Math.min(1, Math.max(0, (now - t0) / D));
          if (mine !== this.run) return;
          // Not in the DOM yet (a skeleton still covers the content: it is projected but only attached once the skeleton goes away) or
          // any more: nobody sees the animation, so end on the real number. Stopping here would freeze the tile on its first frame.
          if (!this.host.nativeElement.isConnected) { this.shown.set(this.final()); return; }
          this.shown.set(this.i18n.number(v * (1 - (1 - p) ** 3), dg));
          if (p < 1) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    });
  }
}
