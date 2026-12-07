import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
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
