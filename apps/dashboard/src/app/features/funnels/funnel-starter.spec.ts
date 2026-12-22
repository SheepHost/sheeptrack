import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AnalyticsApi } from '../../core/api-analytics';
import { Workspace } from '../../core/workspace';
import { FunnelStarter, starterFunnels } from './funnel-starter';

describe('starterFunnels', () => {
  it('goes from the page view through the most frequent events, then keeps the two ends', () => {
    expect(starterFunnels(['$pageview', 'view', 'cart', '$click', 'pay'])).toEqual([['$pageview', 'view', 'cart', 'pay'], ['$pageview', 'pay']]);
  });
  it('gives one idea for one event and none without events of the project', () => {
    expect(starterFunnels(['signup'])).toEqual([['$pageview', 'signup']]);
    expect(starterFunnels([])).toEqual([]);
    expect(starterFunnels(['$pageview', '$error', ' '])).toEqual([]);
  });
  it('stops at four events and ignores repeats', () => {
    expect(starterFunnels(['a', 'a ', 'b', 'c', 'd', 'e'])[0]).toEqual(['$pageview', 'a', 'b', 'c', 'd']);
  });
});

describe('FunnelStarter', () => {
  it('offers a button per idea and gives its steps; the late answer of another project is dropped', async () => {
    const project = signal({ id: 'p1' }), answers: Record<string, (n: string[]) => void> = {};
    const eventNames = vi.fn((p: string) => new Promise<string[]>((r) => { answers[p] = r; }));
    TestBed.configureTestingModule({ providers: [{ provide: AnalyticsApi, useValue: { eventNames } }, { provide: Workspace, useValue: { project } }] });
    const f = TestBed.createComponent(FunnelStarter), chosen = vi.fn();
    f.componentInstance.chosen.subscribe(chosen);
    f.detectChanges();
    expect(f.nativeElement.querySelector('button')).toBeNull();
    project.set({ id: 'p2' }); f.detectChanges();
    answers['p2'](['signup']); answers['p1'](['old']);
    await Promise.resolve(); await Promise.resolve(); f.detectChanges();
    const buttons = f.nativeElement.querySelectorAll('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toContain('signup');
    buttons[0].click();
    expect(chosen).toHaveBeenCalledWith(['$pageview', 'signup']);
  });
});
