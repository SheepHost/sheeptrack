import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlobalFilters } from '../../core/filters';
import { Workspace } from '../../core/workspace';
import { SettingsApi } from '../settings/settings.api';
import { FirstSteps } from './first-steps';

describe('FirstSteps', () => {
  const project = signal<{ id: string; allowedOrigins: string[] } | null>({ id: 'p1', allowedOrigins: ['https://shop.example', 'http://localhost:5173'] });
  const events = vi.fn(), eventNames = vi.fn();
  let personal = true;

  beforeEach(() => {
    vi.useFakeTimers();
    events.mockReset().mockReturnValue(of({ events: [] })); eventNames.mockReset().mockReturnValue(of([]));
    personal = true;
    TestBed.configureTestingModule({ providers: [
      provideRouter([]), { provide: SettingsApi, useValue: { events, eventNames } }, { provide: GlobalFilters, useValue: { params: () => ({}) } },
      { provide: Workspace, useValue: { project, can: () => personal } },
    ] });
  });
  afterEach(() => { TestBed.resetTestingModule(); vi.useRealTimers(); });

  function render() {
    const f = TestBed.createComponent(FirstSteps), arrived = vi.fn();
    f.componentInstance.arrived.subscribe(arrived);
    f.detectChanges();
    return { f, arrived, text: () => (f.nativeElement as HTMLElement).textContent ?? '' };
  }

  it('names the sites without their scheme and links to the installation', () => {
    const { f, text } = render();
    expect(text()).toContain('shop.example, localhost:5173');
    expect((f.nativeElement as HTMLElement).querySelector('a[href="/settings/install"]')).not.toBeNull();
  });

  it('says the address is missing when the project has none', () => {
    project.set({ id: 'p1', allowedOrigins: [] });
    const { text } = render();
    expect(text()).toContain('first.projectNoSite');
    project.set({ id: 'p1', allowedOrigins: ['https://shop.example'] });
  });

  it('tells once when the first event comes in, after an empty answer and a failed one', async () => {
    events.mockReturnValueOnce(of({ events: [] })).mockReturnValueOnce(throwError(() => new Error('offline'))).mockReturnValue(of({ events: [{ name: '$pageview' }] }));
    const { arrived } = render();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(arrived).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(arrived).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(arrived).toHaveBeenCalledTimes(1);
    expect(events).toHaveBeenCalledTimes(3);
  });

  it('asks for the names only when the role cannot see visitors, and never twice at once', async () => {
    personal = false;
    eventNames.mockReturnValue(new Subject()); // never answers
    render();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(events).not.toHaveBeenCalled();
    expect(eventNames).toHaveBeenCalledTimes(1);
  });

  it('stops after 15 minutes, and when it leaves the screen', async () => {
    const { f, arrived } = render();
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    const asked = events.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(events).toHaveBeenCalledTimes(asked);
    const answer = new Subject<unknown>();
    events.mockReturnValue(answer);
    f.destroy(); answer.next({ events: [{ name: 'x' }] }); answer.complete();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(arrived).not.toHaveBeenCalled();
  });
});
