import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, input, model, output, untracked, viewChild } from '@angular/core';
import { Settings } from '../core/settings';
import { spring } from './spring';

export const TRAVEL = 18; // px the knob travels: track 44 - knob 20 - 2*3 padding

function currentX(el: HTMLElement, fallback: number): number {
  const t = getComputedStyle(el).transform;
  return t && t !== 'none' && typeof DOMMatrix !== 'undefined' ? new DOMMatrix(t).m41 : fallback;
}

/**
 * Switch with a spring knob (stiffness 300 / damping 30 via WAAPI linear()). The animation always starts from the knob's
 * live position, so it can be interrupted and reversed at any moment; an external `checked` change (rollback) animates too.
 * With `intercept`, a click only emits `requested` (e.g. to open a prod confirmation sheet) and the parent sets `checked`.
 */
@Component({
  selector: 'st-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" role="switch" [attr.aria-checked]="checked()" [attr.aria-label]="label()" [disabled]="disabled()"
      [class.on]="checked()" [class.busy]="busy()" (click)="click()">
      <span #knob class="knob"></span>
    </button>
  `,
  styles: `
    /* Off: white knob (light --bg, dark --text) on the --border-strong track (3:1 on every surface; knob 3.6:1 light, 5.1:1 dark).
       On: the accent track with an --on-primary knob (white on teal 5.0:1 light, black on teal 11.7:1 dark; a white knob on the bright dark teal was 1.8:1). */
    :host { display: inline-flex; --knob: light-dark(var(--bg), var(--text)); }
    button { position: relative; width: 44px; height: 26px; padding: 3px; border: 0; border-radius: var(--r-pill); background: var(--border-strong); cursor: pointer;
      transition: background-color var(--dur-fast) var(--ease), opacity var(--dur-fast) var(--ease); }
    button::after { content: ''; position: absolute; inset: calc((var(--hit) - 26px) / -2) -4px; } /* 44px touch target */
    button.on { background: var(--primary); }
    button.on:hover:not(:disabled) { background: var(--primary-hover); }
    button.busy { opacity: 0.7; }
    button:disabled { opacity: 0.5; cursor: not-allowed; }
    .knob { display: block; width: 20px; height: 20px; border-radius: 50%; background: var(--knob); box-shadow: 0 1px 3px var(--sh-c), 0 0 0 0.5px var(--border);
      transition: background-color var(--dur-fast) var(--ease); }
    .on .knob { background: var(--on-primary); }
    @media (prefers-contrast: more) { .knob { box-shadow: 0 0 0 1px var(--border-strong); } }
    .on .knob { transform: translateX(18px); }
  `,
})
export class Toggle {
  readonly checked = model(false);
  readonly label = input.required<string>();
  readonly disabled = input(false);
  readonly busy = input(false);
  readonly intercept = input(false);
  readonly requested = output<boolean>();
  private readonly knob = viewChild.required<ElementRef<HTMLElement>>('knob');
  private readonly settings = inject(Settings);
  private shown = this.checked();
  private anim?: Animation;

  constructor() {
    effect(() => { const on = this.checked(); untracked(() => this.move(on)); });
  }

  protected click(): void {
    const next = !this.checked();
    if (this.intercept()) this.requested.emit(next);
    else this.checked.set(next);
  }

  private move(on: boolean): void {
    if (on === this.shown) return;
    const from = currentX(this.knob().nativeElement, this.shown ? TRAVEL : 0);
    this.shown = on;
    this.anim?.cancel();
    const el = this.knob().nativeElement;
    if (this.settings.reducedMotion() || typeof el.animate !== 'function') return;
    const { easing, duration } = spring();
    this.anim = el.animate([{ transform: `translateX(${from}px)` }, { transform: `translateX(${on ? TRAVEL : 0}px)` }], { duration, easing });
  }
}
