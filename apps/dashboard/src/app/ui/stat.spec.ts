import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { I18n } from '../core/i18n';
import { Settings } from '../core/settings';
import { Stat } from './stat';

@Component({ imports: [Stat], template: `<st-stat label="L" [value]="v()" />` })
class Host { v = signal(100); }

describe('Stat count-up', () => {
  let frames: FrameRequestCallback[];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    // The real Settings reads the saved motion preference from storage, which another spec of the same worker may have set to
    // "reduce": the tile then shows the final number at once and these tests failed depending on file order.
    TestBed.configureTestingModule({ providers: [{ provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => false } }] });
  });
  afterEach(() => vi.unstubAllGlobals());

  const shown = (f: { nativeElement: HTMLElement }) => f.nativeElement.querySelector('.value')!.textContent!.trim();

  /** Angular itself may schedule frames: run everything queued so far, far in the future (p = 1). */
  const flush = () => { const q = frames.splice(0); q.forEach((cb) => cb(performance.now() + 10_000)); };

  it('a new value cancels the running animation: its stale frames cannot overwrite the new number', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    expect(shown(f)).toBe('0'); // first appearance animates, nothing painted yet
    const stale = frames.splice(0);
    expect(stale.length).toBeGreaterThan(0);
    f.componentInstance.v.set(200); f.detectChanges();
    expect(shown(f)).toBe('200'); // later values show at once
    stale.forEach((cb) => cb(performance.now() + 10_000)); f.detectChanges(); // an old frame firing late (p = 1) would write "100"
    expect(shown(f)).toBe('200');
    flush(); f.detectChanges();
    expect(shown(f)).toBe('200');
  });

  it('a tile not in the DOM at its first frame (skeleton still covering it) ends on the real number, not on its first frame', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    f.nativeElement.remove(); // projected under a visible skeleton: created, but not attached yet
    const q = frames.splice(0);
    q.forEach((cb) => cb(performance.now() + 20)); // first frame, p ~ 0.05: would paint "14" and stop
    f.detectChanges();
    expect(shown(f)).toBe('100');
    flush(); f.detectChanges(); // no further frame of the animation moves it
    expect(shown(f)).toBe('100');
  });

  it('a connected tile keeps animating: an intermediate frame paints a partial number and asks for the next frame', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    const q = frames.splice(0);
    q.forEach((cb) => cb(performance.now() + 20)); // p ~ 0.05, still attached
    f.detectChanges();
    expect(shown(f)).not.toBe('100');
    expect(shown(f)).not.toBe('0');
    expect(frames.length).toBeGreaterThan(0);
    flush(); f.detectChanges();
    expect(shown(f)).toBe('100');
  });

  it('without a value change the animation reaches the final number', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    flush(); f.detectChanges();
    expect(shown(f)).toBe('100');
  });
});

@Component({ imports: [Stat], template: `<st-stat label="L" [value]="1" [delta]="d()" [invert]="inv()" />` })
class DeltaHost { d = signal<number | null>(null); inv = signal(false); }

describe('Stat delta line', () => {
  beforeEach(async () => {
    TestBed.configureTestingModule({ providers: [{ provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => true } }] });
    await TestBed.inject(I18n).ready; // the English dictionary is a lazy chunk
  });
  const at = (d: number | null, inv = false) => {
    const f = TestBed.createComponent(DeltaHost); f.componentInstance.d.set(d); f.componentInstance.inv.set(inv); f.detectChanges();
    const el = f.nativeElement.querySelector('.delta') as HTMLElement | null;
    return el ? { text: el.textContent!.replace(/\s+/g, ' ').trim(), cls: el.className } : null;
  };

  it('writes the change out with what it is compared with, and the direction as a class', () => {
    expect(at(8)).toEqual({ text: '+8% vs prev. period', cls: expect.stringContaining('up') });
    expect(at(-25)!.text).toBe('-25% vs prev. period');
    expect(at(-25)!.cls).toContain('down');
    expect(at(12, true)!.cls).toContain('down'); // errors: more is bad
  });

  it('reads "no change" when the change rounds to zero, including -0.4 and 0.4', () => {
    for (const d of [0, 0.4, -0.4]) {
      const r = at(d)!;
      expect(r.text).toBe('no change');
      expect(r.cls).not.toMatch(/\b(up|down)\b/);
    }
    expect(at(0.6)!.text).toBe('+1% vs prev. period');
  });

  it('shows no delta line without a comparison or with a value that is not a number', () => {
    expect(at(null)).toBeNull();
    expect(at(Number.NaN)).toBeNull();
    expect(at(Number.POSITIVE_INFINITY)).toBeNull();
  });
});
