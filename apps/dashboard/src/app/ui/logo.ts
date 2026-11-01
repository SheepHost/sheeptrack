import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * SheepTrack mark: two cloven hoofprints in stride, the track a sheep leaves (geometry: docs/brand/BRAND.md, docs/brand/build.py).
 * Decorative: callers always print "SheepTrack" next to it. `draw` sets the rear print down, then the front one, like a step
 * (transform + opacity only, within --dur-signature; reduced motion keeps the fade and drops the offset).
 */
@Component({
  selector: 'st-logo',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '[class.draw]': 'draw()', '[attr.aria-hidden]': 'true' },
  template: `
    <svg viewBox="0 0 64 64" [attr.width]="size()" [attr.height]="size()" fill="var(--primary-text)">
      <g class="rear">
        <path d="M17 30V54A5 5 0 0 1 7 54A33.8 33.8 0 0 1 17 30Z" />
        <path d="M21 28V52A5 5 0 0 0 31 52A33.8 33.8 0 0 0 21 28Z" />
      </g>
      <g class="front">
        <path d="M43 7V31A5 5 0 0 1 33 31A33.8 33.8 0 0 1 43 7Z" />
        <path d="M47 5V29A5 5 0 0 0 57 29A33.8 33.8 0 0 0 47 5Z" />
      </g>
    </svg>
  `,
  styles: `
    :host { display: inline-flex; }
    :host(.draw) g { animation: st-press calc(var(--dur-signature) * 0.6) var(--ease) backwards; }
    :host(.draw) .front { animation-delay: calc(var(--dur-signature) * 0.4); }
    @keyframes st-press { from { opacity: 0; transform: translateY(calc(var(--shift-sm) * -1)); } }
  `,
})
export class Logo {
  readonly size = input(28);
  readonly draw = input(false);
}
