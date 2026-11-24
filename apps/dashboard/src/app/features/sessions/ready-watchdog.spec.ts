import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PLAYER_READY_TIMEOUT_MS, ReadyWatchdog } from './ready-watchdog';

describe('ReadyWatchdog', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('fires once when no ready arrives within the delay', () => {
    const cb = vi.fn();
    const w = new ReadyWatchdog(cb);
    w.arm();
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS - 1);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(cb).toHaveBeenCalledTimes(1);
    expect(w.armed).toBe(false);
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS * 3);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('does not fire when ready arrives in time (even right at the limit)', () => {
    const cb = vi.fn();
    const w = new ReadyWatchdog(cb);
    w.arm();
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS - 1);
    w.ready();
    vi.advanceTimersByTime(PLAYER_READY_TIMEOUT_MS * 2);
    expect(cb).not.toHaveBeenCalled();
  });

  it('arm() again restarts the countdown (iframe reload) instead of stacking timers', () => {
    const cb = vi.fn();
    const w = new ReadyWatchdog(cb, 1000);
    w.arm();
    vi.advanceTimersByTime(900);
    w.arm();
    vi.advanceTimersByTime(900);
    expect(cb).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  it('can be armed again after it fired (retry), and disarm() is idempotent', () => {
    const cb = vi.fn();
    const w = new ReadyWatchdog(cb, 500);
    w.arm();
    vi.advanceTimersByTime(500);
    w.arm();
    vi.advanceTimersByTime(500);
    expect(cb).toHaveBeenCalledTimes(2);
    w.disarm(); w.disarm();
    expect(w.armed).toBe(false);
  });
});
