import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input, viewChild } from '@angular/core';
import { Settings } from '../../core/settings';
import { Blob } from './heatmaps.logic';

const MAX_CANVAS_PX = 16384;

/** Click-density overlay: soft single-hue blobs (accent colour, alpha = log density) drawn on a canvas over the page. */
@Component({
  selector: 'st-heat-canvas',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #cv role="img" [attr.aria-label]="label()"></canvas>`,
  styles: `:host { position: absolute; inset: 0; pointer-events: none; color: var(--accent, var(--series-6)); } canvas { width: 100%; height: 100%; display: block; }`,
})
export class HeatCanvas {
  readonly blobs = input.required<Blob[]>();
  readonly label = input('');
  private readonly cv = viewChild.required<ElementRef<HTMLCanvasElement>>('cv');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly settings = inject(Settings);

  constructor() {
    const destroy = inject(DestroyRef); // inject() is not allowed inside the afterNextRender callback (NG0203)
    afterNextRender(() => {
      const ro = new ResizeObserver(() => this.draw());
      ro.observe(this.host.nativeElement);
      destroy.onDestroy(() => ro.disconnect());
    });
    effect(() => { this.blobs(); this.settings.value(); queueMicrotask(() => this.draw()); }); // theme change -> new accent rgb
  }

  private draw(): void {
    const c = this.cv().nativeElement, r = this.host.nativeElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = Math.min(devicePixelRatio || 1, MAX_CANVAS_PX / r.height); // a long page must stay under the browser canvas size limit
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    const g = c.getContext('2d')!;
    g.scale(dpr, dpr);
    const rgb = getComputedStyle(this.host.nativeElement).color.match(/\d+(\.\d+)?/g)?.slice(0, 3).join(',') ?? '0,0,0';
    const rad = Math.max(14, r.width / 28);
    for (const b of this.blobs()) {
      const x = b.x * r.width, y = b.y * r.height, grad = g.createRadialGradient(x, y, 0, x, y, rad);
      grad.addColorStop(0, `rgba(${rgb},${(0.15 + 0.55 * b.w).toFixed(3)})`);
      grad.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = grad;
      g.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
  }
}
