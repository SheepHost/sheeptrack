import { SkeletonGate } from './skeleton';

describe('SkeletonGate timing (150ms delay, 300ms minimum)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('never shows when loading finishes within 150ms', () => {
    const g = new SkeletonGate();
    g.set(true); vi.advanceTimersByTime(149);
    expect(g.visible()).toBe(false);
    g.set(false); vi.advanceTimersByTime(1000);
    expect(g.visible()).toBe(false);
  });

  it('shows after 150ms and stays at least 300ms even if data arrives immediately', () => {
    const g = new SkeletonGate();
    g.set(true); vi.advanceTimersByTime(150);
    expect(g.visible()).toBe(true);
    vi.advanceTimersByTime(50); g.set(false);       // data arrives 50ms after the skeleton appeared
    vi.advanceTimersByTime(249);
    expect(g.visible()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(g.visible()).toBe(false);
  });

  it('hides right away when it has already been shown for 300ms', () => {
    const g = new SkeletonGate();
    g.set(true); vi.advanceTimersByTime(150 + 400);
    g.set(false); vi.advanceTimersByTime(0);
    expect(g.visible()).toBe(false);
  });
});
