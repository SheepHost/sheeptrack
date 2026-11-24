import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Stat } from './stat';

@Component({ imports: [Stat], template: `<st-stat label="L" [value]="v()" />` })
class Host { v = signal(100); }

describe('Stat count-up', () => {
  let frames: FrameRequestCallback[];
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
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

  it('without a value change the animation reaches the final number', () => {
    const f = TestBed.createComponent(Host); f.detectChanges();
    flush(); f.detectChanges();
    expect(shown(f)).toBe('100');
  });
});
