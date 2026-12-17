import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, afterNextRender, effect, inject, input, viewChild } from '@angular/core';
import { Settings } from '../../core/settings';
import { Blob, canvasDpr } from './heatmaps.logic';

/**
 * Click-density overlay: soft single-hue blobs (alpha = log density) drawn on a canvas over the recorded page.
 * The blobs sit on the customer's page, not on our chrome, so their colour does not follow the dashboard theme: a mid teal between
 * the light and dark accents (#007C80 / #3ED6D0) whose solid colour is 3.1:1 on white and 6.8:1 on black pages (blobs peak at .70
 * opacity), the same as the replay click ripple. A page may override it with --heat; the redraw on theme change keeps that working.
 */
@Component({
  selector: 'st-heat-canvas',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #cv role="img" [attr.aria-label]="label()"></canvas>`,
  styles: `:host { position: absolute; inset: 0; pointer-events: none; color: var(--heat, #00A3A6); } canvas { width: 100%; height: 100%; display: block; }`,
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
      // Theme "system": the OS flips light/dark without touching our settings, and the blob colour was read at draw time.
      const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
      if (mq) {
        const redraw = () => this.draw();
        mq.addEventListener('change', redraw);
        destroy.onDestroy(() => mq.removeEventListener('change', redraw));
      }
    });
    effect(() => { this.blobs(); this.settings.value(); queueMicrotask(() => this.draw()); }); // theme change -> a theme-dependent --heat gets its new rgb
  }

  private draw(): void {
    const c = this.cv().nativeElement, r = this.host.nativeElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const dpr = canvasDpr(r.width, r.height, devicePixelRatio); // a long page must stay under the browser canvas limits (side and area)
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
