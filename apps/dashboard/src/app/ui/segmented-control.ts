import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, afterRenderEffect, computed, inject, input, model } from '@angular/core';
import { Option } from './select';

/**
 * Radio group with a sliding indicator (transform only; under reduced motion it jumps, no displacement). Arrow keys move selection, roving tabindex.
 * The thumb is placed on the checked button's own box (offsetLeft/offsetWidth), so it stays under the right label when the segments are
 * not equal (long labels, a host squeezed by its card or scrolled by its parent). Before the first measure, equal segments are assumed.
 */
@Component({
  selector: 'st-segmented',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: 'radiogroup', '[attr.aria-label]': 'label()', '[style.--n]': 'options().length', '[style.--i]': 'index()' },
  template: `
    <span class="ind" aria-hidden="true"></span>
    @for (o of options(); track o.value; let i = $index) {
      <button type="button" role="radio" [attr.aria-checked]="o.value === value()" [tabindex]="i === index() ? 0 : -1"
        (click)="value.set(o.value)" (keydown)="key($event)">{{ o.label }}</button>
    }
  `,
  styles: `
    /* Pill track with a raised thumb. On the page: --surface track, thumb white with --elev-1 (light) or --surface-2 (dark), both from --control-bg.
       Inside a --surface card or a sheet the track steps to --surface-2 and the dark thumb one step lighter, so neither melts into its background. */
    :host { --seg-track: var(--surface); --seg-thumb: var(--control-bg);
      position: relative; display: inline-grid; grid-auto-flow: column; grid-auto-columns: 1fr; padding: 3px; background: var(--seg-track); border-radius: var(--r-pill); }
    /* Inside a sideways scroller the labels keep their full width and the scroller scrolls; elsewhere they shrink with an ellipsis. */
    :host-context(.scroll) { min-width: max-content; }
    :host-context(.card), :host-context(st-sheet) { --seg-track: var(--surface-2); --seg-thumb: light-dark(var(--control-bg), color-mix(in srgb, var(--text) 14%, var(--surface-2))); }
    .ind { position: absolute; inset: 3px auto 3px 3px; width: var(--seg-w, calc((100% - 6px) / var(--n))); background: var(--seg-thumb); border-radius: var(--r-pill); box-shadow: var(--elev-1);
      transform: translateX(var(--seg-x, calc(var(--i) * 100%))); transition: transform var(--dur-slide) var(--ease); }
    button { position: relative; min-width: 0; min-height: 28px; padding: 0 var(--sp-3); background: none; border: 0; border-radius: var(--r-pill); cursor: pointer;
      font-size: var(--fs-13); letter-spacing: var(--track-13); font-weight: 600; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      transition: color var(--dur-instant) var(--ease); }
    button:hover { color: var(--text); }
    button[aria-checked='true'] { color: var(--text); }
    @media (pointer: coarse) { button { min-height: var(--hit); } } /* touch: --hit (44px) like every other control */
    @media (prefers-contrast: more) { :host { box-shadow: inset 0 0 0 1px var(--border); } .ind { box-shadow: inset 0 0 0 1px var(--border-strong); } }
  `,
})
export class SegmentedControl {
  readonly options = input.required<Option[]>();
  readonly value = model('');
  readonly label = input('');
  protected readonly index = computed(() => Math.max(0, this.options().findIndex((o) => o.value === this.value())));
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  constructor() {
    // After each render where the choice or the options changed: move the thumb, then bring the checked segment into view.
    afterRenderEffect(() => { this.index(); this.options(); this.place(true); });
    // Width changes (a card that shrinks, fonts that load) change the segment boxes without a new render.
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => this.place(false));
      afterNextRender(() => ro.observe(this.host));
      inject(DestroyRef).onDestroy(() => ro.disconnect());
    }
  }

  private place(reveal: boolean): void {
    const b = this.host.querySelectorAll<HTMLButtonElement>(':scope > button')[this.index()];
    if (!b || !b.offsetWidth) return;
    this.host.style.setProperty('--seg-x', `${b.offsetLeft - 3}px`);
    this.host.style.setProperty('--seg-w', `${b.offsetWidth}px`);
    if (reveal) this.reveal(b);
  }

  /** When the host or its parent scrolls sideways and hides the checked segment, scroll that box only (never the page). */
  private reveal(b: HTMLElement): void {
    for (const sc of [this.host, this.host.parentElement]) {
      if (!sc || sc.scrollWidth <= sc.clientWidth + 1 || !/(auto|scroll)/.test(getComputedStyle(sc).overflowX)) continue;
      const box = sc.getBoundingClientRect(), r = b.getBoundingClientRect(), pad = 16;
      if (r.left < box.left) sc.scrollLeft += r.left - box.left - pad;
      else if (r.right > box.right) sc.scrollLeft += r.right - box.right + pad;
      return;
    }
  }

  protected key(e: KeyboardEvent): void {
    const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const n = this.options().length, next = (this.index() + d + n) % n;
    this.value.set(this.options()[next].value);
    queueMicrotask(() => (e.target as HTMLElement).parentElement?.querySelectorAll('button')[next]?.focus());
  }
}
