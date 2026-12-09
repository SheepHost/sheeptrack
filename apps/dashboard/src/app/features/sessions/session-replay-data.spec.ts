import { HttpErrorResponse } from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { PlayerFrame } from './player-frame';
import { ReplaySource, SessionReplay } from './session-replay';

afterEach(() => vi.useRealTimers());

const chunk = { seq: 0, kind: 'dom', bytes: 1, firstTs: '2026-10-01T00:00:00Z', lastTs: '2026-10-01T00:00:01Z' };
const detail = (events: unknown[] = []) => ({ session: { startedAt: '2026-10-01T00:00:00Z', durationMs: 1000 }, events }) as never;

async function mount(source: Partial<ReplaySource>, frame: { embed?: unknown; failed?: boolean; retry?: () => void } = {}) {
  const src: ReplaySource = { detail: async () => detail(), chunks: async () => [chunk] as never, chunk: async () => ({}), ...source } as ReplaySource;
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: PlayerFrame, useValue: { embed: signal('embed' in frame ? frame.embed : { external: false, url: '', target: '*' }), failed: signal(!!frame.failed), retry: frame.retry ?? (() => undefined) } },
      { provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => false } },
    ],
  });
  await TestBed.inject(I18n).ready;
  vi.useFakeTimers();
  const f = TestBed.createComponent(SessionReplay);
  f.componentRef.setInput('source', src);
  f.detectChanges();
  for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(0); f.detectChanges(); }
  return f;
}
const text = (f: { nativeElement: HTMLElement }) => f.nativeElement.textContent ?? '';

describe('SessionReplay: what a failed chunk list means', () => {
  it('a 404 means there is no replay: the empty state', async () => {
    const f = await mount({ chunks: () => Promise.reject(new HttpErrorResponse({ status: 404 })) });
    expect(text(f)).toContain(TestBed.inject(I18n).t('sessions.noReplay'));
    expect(f.nativeElement.querySelector('st-load-error')).toBeNull();
  });
  it('a 500 or a network error is an error with a retry, not "no replay"', async () => {
    for (const status of [500, 0, 403]) {
      TestBed.resetTestingModule();
      const f = await mount({ chunks: () => Promise.reject(new HttpErrorResponse({ status })) });
      expect(text(f), String(status)).not.toContain(TestBed.inject(I18n).t('sessions.noReplay'));
      expect(f.nativeElement.querySelector('st-load-error'), String(status)).not.toBeNull();
    }
  });
});

describe('SessionReplay: a long session cut by the server', () => {
  const ev = (i: number, s: number) => ({ id: 'e' + i, ts: new Date(Date.parse('2026-10-01T00:00:00Z') + s * 1000).toISOString(), name: '$error', distinctId: 'u', props: { message: 'x' } });
  it('says that events are missing, how many and where', async () => {
    const d = { ...(detail([ev(1, 5), ev(2, 600)]) as object), truncated: true, totalEvents: 5002, omitted: { count: 5000, afterIndex: 0, from: '2026-10-01T00:00:05Z', to: '2026-10-01T00:10:00Z' } } as never;
    const f = await mount({ detail: async () => d });
    const t = text(f);
    expect(t).toContain('2 of 5002');
    expect(t).toContain('5000 events');
    expect(f.nativeElement.querySelector('[role=status]')).not.toBeNull();
  });
  it('says nothing for a session that fits, or an unparseable gap bound stays readable', async () => {
    const f = await mount({ detail: async () => ({ ...(detail([ev(1, 5)]) as object), truncated: false, totalEvents: 1, omitted: null }) as never });
    expect(f.nativeElement.querySelector('[role=status]')).toBeNull();
    TestBed.resetTestingModule();
    const g = await mount({ detail: async () => ({ ...(detail([ev(1, 5), ev(2, 9)]) as object), truncated: true, omitted: { count: 3, afterIndex: 0, from: 'bad', to: 'bad' } }) as never });
    expect(text(g)).not.toContain('NaN');
    expect(text(g)).toContain('2 of 5');
  });
});

describe('SessionReplay: seeking before the player is ready', () => {
  it('jump() and seekTo() wait for `ready` and are sent then (they were dropped)', async () => {
    const f = await mount({ detail: async () => detail([{ id: 'e1', ts: '2026-10-01T00:00:30.000Z', name: '$error', distinctId: 'u', props: { message: 'x' } }]) });
    const c = f.componentInstance as unknown as { jump(i: { t: number }): void; seekTo(ms: number): void; onReady(): void; post(m: unknown): void };
    const post = vi.spyOn(c, 'post').mockImplementation(() => undefined);
    c.jump({ t: 30_000 });
    expect(post).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'seek' })); // nothing to send to yet
    c.seekTo(12_000);                                                                   // the last one wins, as a seek() before ready does
    c.onReady();
    const seeks = post.mock.calls.map((x) => x[0] as { type: string; ms?: number }).filter((m) => m.type === 'seek');
    expect(seeks).toHaveLength(1);
    expect(seeks[0].ms).toBeGreaterThanOrEqual(0);
    expect(seeks[0].ms).toBeLessThan(12_000);
  });
});

describe('SessionReplay: player configuration', () => {
  it('shows an error with a retry when the public config could not be read, instead of silently using the internal player', async () => {
    const retry = vi.fn();
    const f = await mount({}, { embed: undefined, failed: true, retry });
    const el: HTMLElement = f.nativeElement;
    expect(el.querySelector('iframe')).toBeNull();
    el.querySelector<HTMLButtonElement>('st-load-error button')!.click();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
