import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HeatCanvas } from './heat-canvas';

@Component({ imports: [HeatCanvas], template: `<st-heat-canvas [blobs]="blobs" label="heat" />` })
class Host { blobs = [{ x: 0.5, y: 0.5, n: 3 }]; }

describe('HeatCanvas', () => {
  let drawn: Uint8ClampedArray | undefined;

  beforeEach(() => {
    drawn = undefined;
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: (img: { data: Uint8ClampedArray }) => { drawn = img.data; },
    } as never);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('colours the place clicked and leaves the rest of the page clear', async () => {
    const f = TestBed.createComponent(Host);
    f.detectChanges(); await f.whenStable();
    await new Promise<void>((r) => queueMicrotask(r));
    const at = (x: number, y: number) => drawn!.slice((y * 400 + x) * 4, (y * 400 + x) * 4 + 4);
    expect(at(200, 150)[0]).toBeGreaterThan(200);
    expect(at(200, 150)[3]).toBeGreaterThan(120);
    expect(at(10, 10)[3]).toBe(0);
    expect(f.nativeElement.querySelector('canvas').getAttribute('aria-label')).toBe('heat');
  });
});
