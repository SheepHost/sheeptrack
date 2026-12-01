import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, input, signal, untracked } from '@angular/core';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';

/** KPI tile. The number counts up over 400ms on first appearance only (tabular figures keep the width stable). */
@Component({
  selector: 'st-stat',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="label small">{{ label() }}</span>
    <span class="value num" aria-hidden="true">{{ shown() }}{{ suffix() }}</span>
    <span class="sr-only">{{ label() }}: {{ final() }}{{ suffix() }}</span>
    @if (delta() !== null) {
      <span class="delta small num" [class.up]="delta()! > 0 !== invert() && delta() !== 0" [class.down]="delta()! > 0 === invert() && delta() !== 0">{{ delta()! > 0 ? '+' : '' }}{{ delta() }}%</span>
    }
  `,
  styles: `
    :host { display: grid; gap: var(--sp-1); align-content: start; }
    .label { color: var(--text-2); }
    .value { font-size: var(--fs-28); line-height: var(--lh-28); letter-spacing: var(--track-28); font-weight: 650; font-variant-numeric: tabular-nums; }
    .delta { justify-self: start; padding: 0 var(--sp-2); border-radius: var(--r-pill); background: var(--surface-2); color: var(--text-2); font-weight: 600; }
    .delta.up { background: var(--success-tint); color: var(--success); } .delta.down { background: var(--danger-tint); color: var(--danger-text); }
  `,
})
export class Stat {
  readonly label = input.required<string>();
  readonly value = input.required<number>();
  readonly suffix = input('');
  readonly delta = input<number | null>(null);
  /** More is worse (errors): an increase reads as bad, not good. */
  readonly invert = input(false);
  private readonly i18n = inject(I18n);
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
