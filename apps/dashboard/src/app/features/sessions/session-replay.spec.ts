import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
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
      provideRouter([]),
      { provide: PlayerFrame, useValue: { embed: signal({ external: false, url: '', target: '*' }), failed: signal(false), retry: () => undefined } },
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

  it('says the player is silent, not the generic load error', async () => {
    const f = await mount();
    const el: HTMLElement = f.nativeElement;
    await vi.advanceTimersByTimeAsync(PLAYER_READY_TIMEOUT_MS); f.detectChanges();
    const i18n = TestBed.inject(I18n);
    const text = el.querySelector('st-load-error')!.textContent ?? '';
    expect(text).toContain(i18n.t('sessions.playerSilent'));
    expect(i18n.t('sessions.playerSilent')).not.toBe('sessions.playerSilent');
    expect(text).not.toContain(i18n.t('observe.error'));
  });

  it('a reset (new replay loaded) cancels the countdown of the previous one', async () => {
    const f = await mount();
    const el: HTMLElement = f.nativeElement;
    await vi.advanceTimersByTimeAsync(PLAYER_READY_TIMEOUT_MS - 1000);
    (f.componentInstance as unknown as { reset(): void }).reset();
    await vi.advanceTimersByTimeAsync(PLAYER_READY_TIMEOUT_MS); f.detectChanges();
    expect(el.querySelector('st-load-error')).toBeNull();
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
