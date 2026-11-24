import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { PlayerFrame } from './player-frame';
import { PLAYER_READY_TIMEOUT_MS } from './ready-watchdog';
import { ReplaySource, SessionReplay } from './session-replay';

afterEach(() => vi.useRealTimers());

async function mount() {
  const source: ReplaySource = {
    detail: async () => ({ session: { startedAt: '2026-10-01T00:00:00Z', durationMs: 1000 }, events: [] }) as never,
    chunks: async () => [{ seq: 0, kind: 'dom', bytes: 1, firstTs: '2026-10-01T00:00:00Z', lastTs: '2026-10-01T00:00:01Z' }],
    chunk: async () => ({}),
  };
  TestBed.configureTestingModule({
    providers: [
      { provide: PlayerFrame, useValue: { embed: signal({ external: false, url: '', target: '*' }) } },
      { provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => false } },
    ],
  });
  await TestBed.inject(I18n).ready;
  vi.useFakeTimers();
  const f = TestBed.createComponent(SessionReplay);
  f.componentRef.setInput('source', source);
  f.detectChanges();
  await vi.advanceTimersByTimeAsync(0); f.detectChanges();
  await vi.advanceTimersByTimeAsync(0); f.detectChanges();
  return f;
}

describe('SessionReplay with a player that never says ready', () => {
  it('shows an error with a retry after 15 s, and retry remounts the iframe', async () => {
    const f = await mount();
    const el: HTMLElement = f.nativeElement;
    const first = el.querySelector('iframe');
    expect(first).not.toBeNull();
    expect(el.querySelector('st-load-error')).toBeNull();

    await vi.advanceTimersByTimeAsync(PLAYER_READY_TIMEOUT_MS - 1); f.detectChanges();
    expect(el.querySelector('st-load-error')).toBeNull();
    await vi.advanceTimersByTimeAsync(1); f.detectChanges();
    expect(el.querySelector('st-load-error')).not.toBeNull();

    el.querySelector<HTMLButtonElement>('st-load-error button')!.click();
    f.detectChanges(); await vi.advanceTimersByTimeAsync(0); f.detectChanges();
    expect(el.querySelector('st-load-error')).toBeNull();
    const second = el.querySelector('iframe');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first); // a fresh iframe, not the stuck one

    // The countdown restarted with the new frame: it stalls again after another 15 s.
    await vi.advanceTimersByTimeAsync(PLAYER_READY_TIMEOUT_MS); f.detectChanges();
    expect(el.querySelector('st-load-error')).not.toBeNull();
  });

  it('shows no error when the player answers in time', async () => {
    const f = await mount();
    const el: HTMLElement = f.nativeElement;
    const win = el.querySelector('iframe')!.contentWindow;
    await vi.advanceTimersByTimeAsync(5000);
    dispatchEvent(new MessageEvent('message', { data: { type: 'ready', version: 1 }, source: win }));
    await vi.advanceTimersByTimeAsync(PLAYER_READY_TIMEOUT_MS * 2); f.detectChanges();
    expect(el.querySelector('st-load-error')).toBeNull();
  });
});
