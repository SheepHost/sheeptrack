import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HeatCanvas } from './heat-canvas';

@Component({ imports: [HeatCanvas], template: `<st-heat-canvas [blobs]="blobs" label="heat" />` })
class Host { blobs = [{ x: 0.5, y: 0.5, w: 1 }]; }

describe('HeatCanvas', () => {
  let listeners: Set<() => void>, stops: string[], color: string;

  beforeEach(() => {
    listeners = new Set(); stops = []; color = 'rgb(10, 20, 30)';
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.stubGlobal('matchMedia', (q: string) => ({
      media: q, matches: false,
      addEventListener: (_: string, l: () => void) => { if (q.includes('color-scheme')) listeners.add(l); },
      removeEventListener: (_: string, l: () => void) => { if (q.includes('color-scheme')) listeners.delete(l); },
    }));
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ width: 400, height: 300, top: 0, left: 0, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      scale() {}, fillRect() {},
      createRadialGradient: () => ({ addColorStop: (_: number, c: string) => stops.push(c) }),
    } as never);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({ color }) as never);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  async function mount() {
    const f = TestBed.createComponent(Host);
    f.detectChanges(); await f.whenStable();
    await new Promise<void>((r) => queueMicrotask(r));
    return f;
  }

  it('redraws with the new accent colour when the OS colour scheme changes', async () => {
    const f = await mount();
    expect(stops[0]).toMatch(/^rgba\(10,20,30,/);
    expect(listeners.size).toBe(1);
    stops.length = 0;
    color = 'rgb(200, 210, 220)';
    listeners.forEach((l) => l());
    expect(stops[0]).toMatch(/^rgba\(200,210,220,/);
    f.destroy();
    expect(listeners.size).toBe(0);
  });
});
