import { afterNextRender, ChangeDetectionStrategy, Component, DestroyRef, effect, ElementRef, inject, input, viewChild } from '@angular/core';
import { Blob, heatColor, heatField, heatSize } from './heatmaps.logic';

/**
 * Click-density overlay drawn over the recorded page: clicks close together add up, then the density is coloured on one scale,
 * teal (few) to yellow to red (many). It stays translucent so that the element under a hot spot can still be read. The colours sit on
 * the customer's page, not on our chrome: they do not follow the dashboard theme.
 */
@Component({
  selector: 'st-heat-canvas',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<canvas #cv role="img" [attr.aria-label]="label()"></canvas>`,
  styles: `:host { position: absolute; inset: 0; pointer-events: none; } canvas { width: 100%; height: 100%; display: block; }`,
})
export class HeatCanvas {
  readonly blobs = input.required<Blob[]>();
  readonly label = input('');
  private readonly cv = viewChild.required<ElementRef<HTMLCanvasElement>>('cv');
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    const destroy = inject(DestroyRef); // inject() is not allowed inside the afterNextRender callback (NG0203)
    afterNextRender(() => {
      const ro = new ResizeObserver(() => this.draw());
      ro.observe(this.host.nativeElement);
      destroy.onDestroy(() => ro.disconnect());
    });
    effect(() => { this.blobs(); queueMicrotask(() => this.draw()); });
  }

  private draw(): void {
    const c = this.cv().nativeElement, r = this.host.nativeElement.getBoundingClientRect();
    if (!r.width || !r.height) return;
    // Soft shapes need few pixels: a small canvas stretched by CSS, whatever the length of the page.
    const { w, h } = heatSize(r.width, r.height);
    c.width = w; c.height = h;
    const field = heatField(this.blobs(), w, h, Math.max(4, w / 30));
    const g = c.getContext('2d')!, img = g.createImageData(w, h);
    for (let i = 0; i < field.length; i++) if (field[i] > 0) img.data.set(heatColor(field[i]), i * 4);
    g.putImageData(img, 0, 0);
  }
}
