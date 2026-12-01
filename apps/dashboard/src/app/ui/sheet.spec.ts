import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import { Sheet } from './sheet';

@Component({ imports: [Sheet], template: `<st-sheet [(open)]="open" title="T"><p>x</p></st-sheet>` })
class Host { open = signal(false); }

describe('Sheet', () => {
  /** The exit animation is a promise we settle by hand (150 ms in the browser). */
  function setup() {
    const f = TestBed.createComponent(Host); f.detectChanges();
    const dlg = (f.nativeElement as HTMLElement).querySelector('dialog')!;
    let end!: () => void;
    const finished = new Promise<void>((r) => (end = r));
    (dlg.querySelector('.panel') as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [{ finished }];
    const settle = async () => { end(); await finished; await Promise.resolve(); await Promise.resolve(); };
    return { f, h: f.componentInstance, dlg, settle };
  }

  it('opens and closes once the exit animation is over', async () => {
    const { f, h, dlg, settle } = setup();
    h.open.set(true); f.detectChanges();
    expect(dlg.open).toBe(true);
    h.open.set(false); f.detectChanges();
    expect(dlg.open).toBe(true); // still sliding out
    expect(dlg.classList.contains('closing')).toBe(true);
    await settle();
    expect(dlg.open).toBe(false);
    expect(dlg.classList.contains('closing')).toBe(false);
  });

  it('closed then reopened during the exit animation: it stays open, as the model says', async () => {
    const { f, h, dlg, settle } = setup();
    h.open.set(true); f.detectChanges();
    h.open.set(false); f.detectChanges();
    h.open.set(true); f.detectChanges();     // reopened before the animation ended
    expect(dlg.classList.contains('closing')).toBe(false);
    await settle();                          // the old exit finishes now
    expect(h.open()).toBe(true);
    expect(dlg.open).toBe(true);             // it used to be closed here, with the model still open
    h.open.set(false); f.detectChanges();    // and a later close still works
    expect(dlg.classList.contains('closing')).toBe(true);
  });
});
