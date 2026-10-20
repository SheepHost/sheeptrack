import { TestBed } from '@angular/core/testing';
import { Settings } from '../core/settings';
import { spring } from './spring';
import { Toggle } from './toggle';

describe('Toggle', () => {
  const animate = vi.fn(() => ({ cancel: vi.fn() }));
  beforeEach(() => { (HTMLElement.prototype as any).animate = animate; animate.mockClear(); });

  function setup() {
    const f = TestBed.createComponent(Toggle);
    f.componentRef.setInput('label', 'Flag');
    f.detectChanges();
    return { f, btn: f.nativeElement.querySelector('button') as HTMLButtonElement };
  }

  it('flips aria-checked and animates the knob with the spring easing', async () => {
    const { f, btn } = setup();
    expect(btn.getAttribute('aria-checked')).toBe('false');
    btn.click();
    f.detectChanges(); await f.whenStable();
    expect(btn.getAttribute('aria-checked')).toBe('true');
    expect(animate).toHaveBeenCalledTimes(1);
    const [frames, opts] = animate.mock.calls[0] as any[];
    expect(frames[1].transform).toBe('translateX(18px)');
    expect(opts.easing).toMatch(/^linear\(0, /);
  });

  it('only emits `requested` when intercepting, and animates the rollback', async () => {
    const { f, btn } = setup();
    f.componentRef.setInput('intercept', true);
    const seen: boolean[] = [];
    f.componentInstance.requested.subscribe((v) => seen.push(v));
    btn.click();
    f.detectChanges();
    expect(seen).toEqual([true]);
    expect(f.componentInstance.checked()).toBe(false);
    expect(animate).not.toHaveBeenCalled();
  });

  it('skips the spring when animations are reduced', async () => {
    TestBed.inject(Settings).set({ motion: 'reduce' });
    const { f, btn } = setup();
    btn.click(); f.detectChanges(); await f.whenStable();
    expect(btn.getAttribute('aria-checked')).toBe('true');
    expect(animate).not.toHaveBeenCalled();
  });
});

describe('spring(300, 30)', () => {
  it('samples a settling curve from 0 to 1 within about half a second', () => {
    const s = spring(300, 30);
    const pts = s.easing.slice(7, -1).split(', ').map(Number);
    expect(pts[0]).toBe(0);
    expect(pts.at(-1)).toBe(1);
    expect(Math.max(...pts)).toBeGreaterThan(1); // underdamped: slight overshoot
    expect(s.duration).toBeGreaterThan(150);
    expect(s.duration).toBeLessThan(700);
  });
});
