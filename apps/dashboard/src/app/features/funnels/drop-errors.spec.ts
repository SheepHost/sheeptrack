import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';
import { DropErrors } from '../../core/api-analytics';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { DropErrorsView } from './drop-errors';

const base: DropErrors = { total: 21, examined: 21, withoutSession: 0, affected: 14, errors: 9, failedRequests: 6, rageClicks: 0, topErrors: [{ issueId: 'i1', title: 'TypeError: x', users: 8 }, { issueId: null, title: 'Gone', users: 1 }],
  topRequests: [{ method: 'POST', host: null, path: '/api/pay', status: 500, users: 5 }, { method: 'GET', host: 'cdn.test', path: '/a.js', status: 0, users: 1 }] };

describe('problems met before a funnel drop', () => {
  async function view(d: Partial<DropErrors> | null) {
    TestBed.configureTestingModule({ providers: [provideRouter([]), { provide: Settings, useValue: { value: signal({ theme: 'light', lang: 'en' }), reducedMotion: () => true } }] });
    await TestBed.inject(I18n).ready;
    const f = TestBed.createComponent(DropErrorsView);
    f.componentRef.setInput('data', d && { ...base, ...d }); f.detectChanges();
    return f.nativeElement as HTMLElement;
  }
  const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ');

  it('says how many people met a problem, then the most frequent ones', async () => {
    const el = await view({});
    expect(text(el)).toContain('14 of 21 users (67%) met at least one problem');
    expect(el.querySelectorAll('.counts li').length).toBe(2); // nobody rage-clicked: no line at zero
    const links = [...el.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href')!.split('?')[0])).toEqual(['/errors/i1']); // an error group that no longer exists has no link
    expect(text(el)).toContain('POST /api/pay answered 500');
    expect(text(el)).toContain('GET cdn.test/a.js did not answer');
    expect(text(el)).toContain('1 user');
    expect(text(el)).not.toContain('most recent drops');
  });
  it('one person, and no request address for a role without personal data', async () => {
    const el = await view({ affected: 1, errors: 1, failedRequests: 0, topErrors: [], topRequests: [] });
    expect(text(el)).toContain('1 of 21 users (5%)');
    expect(el.querySelector('.tops')).toBeNull();
  });
  it('nothing met', async () => expect(text(await view({ affected: 0, errors: 0, failedRequests: 0 }))).toContain('No error, no failed request'));
  it('no session at all is not "no problem"', async () => {
    const el = await view({ affected: 0, withoutSession: 21 });
    expect(text(el)).toContain('belong to no session'); expect(text(el)).not.toContain('No error');
  });
  it('says when only a part was looked at', async () => {
    const el = await view({ total: 5000, examined: 2000, withoutSession: 1 });
    expect(text(el)).toContain('Based on the 2,000 most recent drops.'); expect(text(el)).toContain('1 user has no known session');
  });
  it('shows nothing when nobody dropped or nothing is loaded', async () => {
    expect((await view({ total: 0, examined: 0, affected: 0 })).querySelector('.box')).toBeNull();
    TestBed.resetTestingModule();
    expect((await view(null)).querySelector('.box')).toBeNull();
  });
});
