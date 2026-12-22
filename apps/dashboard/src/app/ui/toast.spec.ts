import { TestBed } from '@angular/core/testing';
import { Toasts } from './toast';

describe('Toasts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('the same message again replaces the one on screen and lasts its full time; other messages and tones stack', () => {
    const t = TestBed.inject(Toasts), shown = () => t.items().map((i) => `${i.tone} ${i.message}`);
    t.show('Saved', 'success'); t.show('Failed', 'error');
    vi.advanceTimersByTime(3000);
    t.show('Saved', 'success');
    expect(shown()).toEqual(['error Failed', 'success Saved']);
    t.show('Saved', 'error');
    expect(t.items()).toHaveLength(3);
    vi.advanceTimersByTime(2000); // the first "Saved" would be gone by now
    expect(shown()).toEqual(['success Saved', 'error Saved']);
    vi.advanceTimersByTime(3000);
    expect(shown()).toEqual([]);
  });
});
