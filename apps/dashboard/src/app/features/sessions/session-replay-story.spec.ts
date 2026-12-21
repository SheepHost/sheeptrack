import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18n } from '../../core/i18n';
import { Settings } from '../../core/settings';
import { PlayerFrame } from './player-frame';
import { ReplaySource, SessionReplay } from './session-replay';
import rich from './testing/rich-session.json';

afterEach(() => vi.useRealTimers());

const chunk = { seq: 0, kind: 'dom', bytes: 1, firstTs: rich.origin, lastTs: rich.session.endedAt };
const session = { id: 'S1', distinctId: 'cust_1042', startedAt: rich.session.startedAt, endedAt: rich.session.endedAt, durationMs: rich.session.durationMs, os: 'macOS', appVersion: '2.4.1' };
const richDetail = (extra: Record<string, unknown> = {}) => ({ session, events: rich.events, ...extra }) as never;

async function mount(opts: { detail?: unknown; chunks?: unknown[]; shared?: boolean; comments?: unknown[] } = {}) {
  const src: ReplaySource = { detail: async () => (opts.detail ?? richDetail()) as never, chunks: async () => (opts.chunks ?? [chunk]) as never, chunk: async () => ({}) };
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
  f.componentRef.setInput('source', src);
  if (opts.shared) f.componentRef.setInput('shared', true);
  if (opts.comments) f.componentRef.setInput('comments', opts.comments);
  f.detectChanges();
  for (let i = 0; i < 3; i++) { await vi.advanceTimersByTimeAsync(0); f.detectChanges(); }
  return f;
}
const el = (f: ComponentFixture<SessionReplay>): HTMLElement => f.nativeElement;
const text = (f: ComponentFixture<SessionReplay>) => el(f).textContent?.replace(/\s+/g, ' ') ?? '';
type Inner = { onReady(): void; post(m: unknown): void };
function spyPost(f: ComponentFixture<SessionReplay>) {
  const c = f.componentInstance as unknown as Inner;
  return vi.spyOn(c, 'post').mockImplementation(() => undefined);
}
const sentOf = (spy: ReturnType<typeof spyPost>, type: string) => spy.mock.calls.map((x) => x[0] as { type: string; items?: { kind?: string; label?: string; t?: number }[] }).filter((m) => m.type === type);

describe('SessionReplay: the visit told as a story', () => {
  it('header: the person, then one sentence with date, duration, pages, source, system and version', async () => {
    const f = await mount();
    expect(el(f).querySelector('h1')?.textContent).toContain('cust_1042');
    const sub = el(f).querySelector('.sub')?.textContent ?? '';
    expect(sub).toContain('1 min 13 s over 5 pages.');
    expect(sub).toContain('Came from the « hiver » campaign (newsletter).');
    expect(sub).toContain('macOS, version 2.4.1.');
  });

  it('lists the 3 problems in one sentence each, folds the broken pay button into one, and shows the journey', async () => {
    const f = await mount();
    const issues = [...el(f).querySelectorAll('.issues li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    expect(el(f).querySelector('.issues h2')?.textContent).toContain('3 problems during the visit');
    expect(issues).toHaveLength(3);
    expect(issues.some((s) => /6 clicks on .*pay.*, all with an error/.test(s) && s.includes('TypeError'))).toBe(true);
    expect(issues.some((s) => s.includes('/api/promo') && s.includes('500'))).toBe(true);
    expect(issues.some((s) => s.includes('/api/contact') && s.includes('no answer'))).toBe(true);
    const steps = [...el(f).querySelectorAll('.journey .step')];
    expect(steps).toHaveLength(5);
    expect(steps[0].textContent).toContain('Home');
    expect(steps[0].textContent).toContain('Page seen in full');
    expect(text(f)).toContain('add_to_cart');
  });

  it('story tab: plain rows under sticky page headers, the idle pause, and no row for an event a click fired', async () => {
    const f = await mount();
    const pages = el(f).querySelectorAll('ol.story > li.pg');
    expect(pages).toHaveLength(5);
    const rows = [...el(f).querySelectorAll('ol.story > li.row')].map((r) => r.textContent?.replace(/\s+/g, ' ') ?? '');
    expect(rows.some((r) => r.includes('No activity for 25 s'))).toBe(true);
    expect(rows.filter((r) => /^\s*\S+\s*Event checkout_clicked/.test(r))).toHaveLength(0); // a line of its click, not a row
    expect(rows.some((r) => r.includes('Event checkout_clicked ×6'))).toBe(true);
    expect(getComputedStyle(el(f).querySelector('ol.story > li.row')!).contentVisibility).toBe('auto');
  });

  it('click labels sent by the player replace the words guessed from the selector', async () => {
    const f = await mount();
    const frame = el(f).querySelector('iframe')!;
    const before = text(f);
    const payClick = rich.events.find((e) => e.name === '$errorclick')!;
    const t = Date.parse(payClick.ts) - Date.parse(rich.origin);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'labels', items: [{ t, text: 'Payer maintenant' }] }, source: frame.contentWindow }));
    f.detectChanges();
    expect(before).not.toContain('Payer maintenant');
    expect(text(f)).toContain('« Payer maintenant »');
    // a message from any other window is ignored
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'labels', items: [{ t, text: 'Spoofed' }] }, source: window }));
    f.detectChanges();
    expect(text(f)).not.toContain('Spoofed');
  });

  it('sends the player the pages as segments and only problems and comments as markers (never every click)', async () => {
    const comments = [{ id: 'c1', sessionId: 'S1', offsetMs: 3000, text: 'look here', createdAt: '', author: { id: 'u', name: 'Ann' } }];
    const f = await mount({ comments });
    const post = spyPost(f);
    (f.componentInstance as unknown as Inner).onReady();
    const seg = sentOf(post, 'segments')[0];
    expect(seg.items!.map((s) => s.label)).toEqual(['Home', '/produits', '/produits/plaid-basque', '/panier', '/contact']);
    expect((seg.items as unknown as { url?: string }[]).every((s) => /^https?:\/\//.test(s.url ?? ''))).toBe(true); // the address bar follows a single-page app
    expect(sentOf(post, 'lang')).toHaveLength(1);
    const markers = sentOf(post, 'markers').at(-1)!.items!;
    expect(markers.map((m) => m.kind).sort()).toEqual(['comment', 'errorclick', 'network', 'network']);
    expect(markers.some((m) => m.kind === 'click')).toBe(false);
    expect(sentOf(post, 'network')).toHaveLength(1);
    expect(sentOf(post, 'console')).toHaveLength(1);
    // a deleted comment: the whole list is sent again (the player replaces it), without the comment
    post.mockClear();
    f.componentRef.setInput('comments', []);
    f.detectChanges();
    const after = sentOf(post, 'markers').at(-1)!.items!;
    expect(after.some((m) => m.kind === 'comment')).toBe(false);
    expect(after).toHaveLength(3);
  });

  it('the play arrow of a problem plays from 2 s before it; a page of the journey shows that page, not the one before', async () => {
    const f = await mount();
    const post = spyPost(f);
    el(f).querySelector<HTMLButtonElement>('.issue')!.click(); // the player is not ready yet: both wait for it
    (f.componentInstance as unknown as Inner).onReady();
    const order = () => post.mock.calls.map(([m]) => m as unknown as { type: string; ms?: number }).filter((m) => m.type === 'seek' || m.type === 'play');
    expect(order().map((m) => m.type)).toEqual(['seek', 'play']);
    const problem = (f.componentInstance as unknown as { problems(): { t: number }[] }).problems()[0];
    expect(order()[0].ms).toBe(Math.max(0, problem.t - 2000));
    post.mockClear();
    el(f).querySelector<HTMLButtonElement>('.issue')!.click();
    expect(order().map((m) => m.type)).toEqual(['seek', 'play']);
    post.mockClear();
    const visit = (f.componentInstance as unknown as { visits(): { t: number; end: number }[] }).visits()[1];
    el(f).querySelectorAll<HTMLButtonElement>('.journey .step')[1].click();
    expect(order()).toEqual([{ type: 'seek', ms: Math.min(visit.t + 500, visit.end) }]);
  });

  it('without a second domain for the player, says why a recorded page stays blank; not for Android images', async () => {
    expect(text(await mount())).toContain('PLAYER_ORIGIN');
    TestBed.resetTestingModule();
    expect(text(await mount({ chunks: [{ ...chunk, kind: 'frames' }] }))).not.toContain('PLAYER_ORIGIN');
    TestBed.resetTestingModule();
    const shared = await mount({ shared: true });
    expect(text(shared)).toContain('PLAYER_ORIGIN');
    expect(el(shared).querySelector('.notice a')).toBeNull(); // the guide is behind the login
  });

  it('the Problems and Notes tabs carry their counts; Notes shows the projected comments', async () => {
    const f = await mount({ comments: [{ id: 'c1', offsetMs: 0, text: 'x' }] });
    const tabs = [...el(f).querySelectorAll('st-segmented button')].map((b) => b.textContent?.trim());
    expect(tabs).toEqual(['Story', 'Problems 3', 'Notes 1']);
    (el(f).querySelectorAll('st-segmented button')[1] as HTMLButtonElement).click();
    f.detectChanges();
    expect(el(f).querySelectorAll('ol.story > li.row')).toHaveLength(3);
    expect(el(f).querySelector('details.tech')).toBeNull();
  });

  it('technical detail: closed by default, then the raw events, network and console', async () => {
    const f = await mount();
    const det = el(f).querySelector<HTMLDetailsElement>('details.tech')!;
    expect(det.textContent).toContain('66 events');
    expect(el(f).querySelectorAll('ol.items > li')).toHaveLength(0); // not rendered while closed
    det.open = true; det.dispatchEvent(new Event('toggle'));
    f.detectChanges();
    expect(el(f).querySelectorAll('ol.items')[0].querySelectorAll('li')).toHaveLength(66);
    expect(text(f)).toContain('/api/promo');
  });

  it('share link: same story and problems, but no technical detail, no notes, nothing sent to the player panel', async () => {
    const f = await mount({ shared: true });
    expect(el(f).querySelector('details.tech')).toBeNull();
    expect([...el(f).querySelectorAll('st-segmented button')].map((b) => b.textContent?.trim())).toEqual(['Story', 'Problems 3']);
    expect(el(f).querySelectorAll('.issues li')).toHaveLength(3);
    const post = spyPost(f);
    (f.componentInstance as unknown as Inner).onReady();
    expect(sentOf(post, 'network')).toHaveLength(0);
    expect(sentOf(post, 'console')).toHaveLength(0);
  });

  it('share link: problems and story in plain words, without exception text, request lines or event names', async () => {
    const f = await mount({ shared: true });
    const issues = [...el(f).querySelectorAll('.issues li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    expect(issues.some((s) => /6 clicks on .*pay.*, all with an error/.test(s))).toBe(true);
    expect(issues.filter((s) => /request failed/i.test(s))).toHaveLength(2);
    (el(f).querySelectorAll('st-segmented button')[1] as HTMLButtonElement).click(); // Problems tab too
    f.detectChanges();
    const all = text(f);
    (el(f).querySelectorAll('st-segmented button')[0] as HTMLButtonElement).click();
    f.detectChanges();
    for (const s of [all, text(f)]) {
      expect(s).not.toMatch(/TypeError|Cannot read|\/api\/|POST|GET |localhost|checkout_clicked|add_to_cart|Event /);
    }
    const post = spyPost(f);
    (f.componentInstance as unknown as Inner).onReady();
    expect(JSON.stringify(sentOf(post, 'markers'))).not.toMatch(/TypeError|\/api\/|POST/); // the bar's tooltips too
  });
});

describe('SessionReplay: no video recording', () => {
  const t = (k: string) => TestBed.inject(I18n).t(k);
  const noReplay = (replay?: unknown) => mount({ chunks: [], detail: richDetail(replay === undefined ? {} : { replay }) });

  it('a known reason nobody can act on: the sentence, "nothing to do", no link; the story stays readable and clickable', async () => {
    const f = await noReplay({ status: 'not_recorded', reason: 'no_consent', possible: [] });
    expect(text(f)).toContain(t('sessions.noReplay'));
    expect(el(f).querySelector('.reason')?.textContent).toContain(t('sessions.cause.no_consent'));
    expect(text(f)).toContain(t('sessions.missing.visitorChoice'));
    expect(el(f).querySelector('.reason a')).toBeNull();
    expect(el(f).querySelector('iframe')).toBeNull();
    expect(el(f).querySelector<HTMLDetailsElement>('.missing details')!.open).toBe(false);
    const rows = el(f).querySelectorAll<HTMLButtonElement>('ol.story > li.row button');
    expect([...rows].every((b) => !b.disabled)).toBe(true);
    rows[4].click(); f.detectChanges();
    expect(rows[4].classList.contains('now')).toBe(true); // no seek, but the row is chosen
  });

  it('a reason the project can fix: a link to the right settings page', async () => {
    const cases: [string, string][] = [['disabled', '/settings/project'], ['no_banner', '/settings/consent'], ['out_of_region', '/settings/consent'], ['quota', '/organization'], ['script_blocked', '/settings/install'], ['not_sampled', '/settings/project']];
    for (const [reason, href] of cases) {
      TestBed.resetTestingModule();
      const f = await noReplay({ status: 'not_recorded', reason, possible: [] });
      expect(el(f).querySelector('.reason')?.textContent, reason).toContain(t('sessions.cause.' + reason));
      expect(el(f).querySelector('.reason a')?.getAttribute('href'), reason).toBe(href);
    }
  });

  it('share link: the status only, never the internal cause (quota, sampling, settings) nor the list of causes', async () => {
    const all = ['quota', 'not_sampled', 'disabled', 'paused', 'no_consent'];
    for (const replay of [{ status: 'not_recorded', reason: 'quota', possible: [] }, { status: 'unknown', reason: null, possible: all }, undefined]) {
      TestBed.resetTestingModule();
      const s = await mount({ chunks: [], shared: true, detail: richDetail(replay ? { replay } : {}) });
      expect(text(s)).toContain(t('sessions.noReplay'));
      expect(text(s)).toContain(t('sessions.missing.story'));
      for (const c of all) expect(text(s), JSON.stringify(replay)).not.toContain(t('sessions.cause.' + c));
      expect(el(s).querySelector('.missing details, .reason, .missing a')).toBeNull();
    }
    TestBed.resetTestingModule();
    const p = await mount({ shared: true, detail: richDetail({ replay: { status: 'partial', reason: 'quota', possible: [] } }) });
    expect(text(p)).toContain(t('sessions.partial'));
    expect(text(p)).not.toContain(t('sessions.cause.quota'));
  });

  it('expired: the retention sentence, even when the server gives no reason with the status', async () => {
    const f = await noReplay({ status: 'expired', reason: null, possible: [] });
    expect(el(f).querySelector('.reason')?.textContent).toContain(t('sessions.cause.expired'));
  });

  it('unknown with causes inferred from the settings: those causes, open, most likely first', async () => {
    const f = await noReplay({ status: 'unknown', reason: null, possible: ['not_sampled', 'no_banner'] });
    expect(text(f)).toContain(t('sessions.missing.unknownInferred'));
    const d = el(f).querySelector<HTMLDetailsElement>('.missing details')!;
    expect(d.open).toBe(true);
    expect([...d.querySelectorAll('li')].map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      `${t('sessions.cause.not_sampled')} ${t('sessions.action.not_sampled')}`, `${t('sessions.cause.no_banner')} ${t('sessions.action.no_banner')}`,
    ]);
  });

  it('an older server (no field) or junk in it: the generic possible causes', async () => {
    for (const replay of [undefined, null, 'x', { status: 'bogus', reason: 'nope', possible: 'x' }]) {
      TestBed.resetTestingModule();
      const f = await noReplay(replay);
      expect(text(f), String(replay)).toContain(t('sessions.missing.unknown'));
      expect(el(f).querySelectorAll('.missing details li').length, String(replay)).toBe(6);
    }
  });

  it('a partial recording plays and says what is missing', async () => {
    const f = await mount({ detail: richDetail({ replay: { status: 'partial', reason: 'quota', possible: [] } }) });
    expect(el(f).querySelector('iframe')).not.toBeNull();
    expect(text(f)).toContain(t('sessions.partial'));
    expect(text(f)).toContain(t('sessions.cause.quota'));
  });
});
