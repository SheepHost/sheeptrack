import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsApi } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { PlayerFrame } from '../sessions/player-frame';
import { PLAYER_READY_TIMEOUT_MS } from '../sessions/ready-watchdog';
import { HeatSnapshot } from './heat-snapshot';
import { snapshotKey } from './heatmaps.logic';

afterEach(() => vi.useRealTimers());

async function mount() {
  TestBed.configureTestingModule({
    providers: [
      { provide: PlayerFrame, useValue: { embed: signal({ external: false, url: '', target: '*' }) } },
      { provide: AnalyticsApi, useValue: {} },
      { provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }) } },
    ],
  });
  await TestBed.inject(I18n).ready;
  vi.useFakeTimers();
  const f = TestBed.createComponent(HeatSnapshot);
  f.componentRef.setInput('project', 'p1'); f.componentRef.setInput('sessionId', 's1'); f.componentRef.setInput('showSeq', 3); f.componentRef.setInput('showAt', '2026-10-01T00:00:00Z');
  const failed: string[] = [];
  f.componentInstance.failed.subscribe((k) => failed.push(k));
  f.detectChanges();
  return { f, failed };
}

describe('HeatSnapshot player that never says ready', () => {
  it('reports the snapshot as failed after 15 s, once', async () => {
    const { f, failed } = await mount();
    expect(f.nativeElement.querySelector('iframe')).not.toBeNull();
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS - 1);
    expect(failed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(failed).toEqual([snapshotKey({ sessionId: 's1', showSeq: 3, showAt: '2026-10-01T00:00:00Z' })]);
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS * 2);
    expect(failed).toHaveLength(1);
  });

  it('does not report anything once destroyed', async () => {
    const { f, failed } = await mount();
    f.destroy();
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS * 2);
    expect(failed).toEqual([]);
  });
});
