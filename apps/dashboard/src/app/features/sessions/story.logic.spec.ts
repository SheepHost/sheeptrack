import { describe, expect, it } from 'vitest';
import { TimelineEvent } from '../../core/api-observe';
import { buildStory, indexAt, labelAt, mergeLabels, pathOf, sourceOf, StoryRow, targetOf } from './story.logic';
import { clock, pageName } from './story.text';
import rich from './testing/rich-session.json';

const T0 = Date.parse('2026-10-25T10:00:00.000Z');
let n = 0;
const ev = (name: string, s: number, props: Record<string, unknown> = {}): TimelineEvent => ({ id: `e${n++}`, ts: new Date(T0 + s * 1000).toISOString(), name, distinctId: 'u', props });
const types = (rows: StoryRow[]) => rows.map((r) => r.type);

describe('the rich demo session (recorded by the real web SDK)', () => {
  const origin = Date.parse(rich.origin);
  const s = buildStory(rich.events as TimelineEvent[], origin, Date.parse(rich.session.endedAt) - origin);

  it('has one journey step per page view, with the time spent and how far the page was scrolled', () => {
    expect(s.visits.map((v) => v.path)).toEqual(['/', '/produits', '/produits/plaid-basque', '/panier', '/contact']);
    expect(s.visits.map((v) => Math.round((v.end - v.t) / 1000))).toEqual([9, 4, 9, 35, 16]);
    // the scroll of /produits shares its millisecond with the next page view: still counted for /produits
    expect(s.visits.map((v) => v.scroll)).toEqual([100, 100, 99, 100, 100]);
    expect(s.visits[2].tags).toEqual(['add_to_cart']);
    expect(s.visits[3].tags).toEqual(['checkout_clicked']);
    expect(s.visits.map((v) => v.problems)).toEqual([0, 0, 0, 2, 1]);
  });

  it('came from the "hiver" e-mail campaign', () => {
    expect(s.source).toEqual({ kind: 'campaign', campaign: 'hiver', source: 'newsletter' });
  });

  it('folds the broken pay button into one row: 6 clicks, 6 errors, a rage click, the events it fired', () => {
    const burst = s.rows.filter((r) => r.type === 'burst');
    expect(burst).toHaveLength(1);
    expect(burst[0]).toMatchObject({ target: { kind: 'button', label: 'pay' }, errors: 6, rage: true, dead: 6, events: Array(6).fill('checkout_clicked') });
    expect((burst[0] as { clicks: number[] }).clicks).toHaveLength(6);
    expect((burst[0] as { error: string }).error).toContain('TypeError');
  });

  it('tells a failed request with the click that sent it, and never lists the events a click fired twice', () => {
    const clicks = s.rows.filter((r): r is Extract<StoryRow, { type: 'click' }> => r.type === 'click');
    const promo = clicks.find((c) => c.target.label === 'apply promo')!;
    expect(promo.request).toEqual({ method: 'POST', path: '/api/promo', status: 500 });
    const send = clicks.find((c) => c.target.label === 'send')!;
    expect(send.request).toEqual({ method: 'POST', path: 'localhost:9/api/contact', status: 0 }); // another host: kept in the path
    expect(clicks.find((c) => c.target.label === 'add to cart')!.events).toEqual(['add_to_cart']);
    expect(s.rows.filter((r) => r.type === 'event')).toEqual([]); // both custom events are lines of their clicks
    expect(clicks.find((c) => c.target.label === 'promo')!.target.kind).toBe('field');
  });

  it('tells the 25 s without activity, and lists 3 problems in time order', () => {
    const idle = s.rows.filter((r): r is Extract<StoryRow, { type: 'idle' }> => r.type === 'idle');
    expect(idle).toHaveLength(1);
    expect(Math.round(idle[0].ms / 1000)).toBe(25);
    expect(s.problems.map((p) => p.type)).toEqual(['click', 'burst', 'click']);
    expect(s.problems.map((p) => p.t)).toEqual([...s.problems.map((p) => p.t)].sort((a, b) => a - b));
  });

  it('rows are in time order and each page row comes first on its page', () => {
    const ts = s.rows.map((r) => r.t);
    expect(ts).toEqual([...ts].sort((a, b) => a - b));
    expect(types(s.rows).filter((t) => t === 'page')).toHaveLength(5);
    let page = -1;
    for (const r of s.rows) { if (r.type === 'page') page = r.visit; else if (r.type !== 'idle') expect(r.visit).toBe(page); }
  });
});

describe('buildStory edge cases', () => {
  it('an empty session has no rows, no pages and no source', () => {
    expect(buildStory([], T0, 0)).toEqual({ visits: [], rows: [], problems: [], source: null });
  });

  it('a session without any page view still tells its events (5000 of them, quickly)', () => {
    const evs = Array.from({ length: 5000 }, (_, i) => ev('step_' + i, i / 10));
    const t = performance.now();
    const s = buildStory(evs, T0, 600_000);
    expect(performance.now() - t).toBeLessThan(500);
    expect(s.rows).toHaveLength(5000);
    expect(s.visits).toEqual([]);
    expect(s.rows.every((r) => r.type === 'event')).toBe(true);
  });

  it('two clicks on different targets are two rows; clicks with nothing wrong are not a problem', () => {
    const s = buildStory([ev('$pageview', 0, { url: 'https://shop.example/' }), ev('$autocapture', 1, { selector: 'a#one', tag: 'a' }), ev('$autocapture', 1.5, { selector: 'a#one', tag: 'a' }), ev('$autocapture', 2, { selector: 'button#two', tag: 'button' })], T0, 10_000);
    expect(types(s.rows)).toEqual(['page', 'click', 'click', 'click']);
    expect(s.problems).toEqual([]);
  });

  it('a dead click alone is a problem; a rage click without its clicks (SDK cap) too', () => {
    const s = buildStory([ev('$autocapture', 1, { selector: 'button#x', tag: 'button' }), ev('$deadclick', 2, { selector: 'button#x' }), ev('$rageclick', 30, { selector: 'div.card', count: 3 })], T0, 60_000);
    expect(s.problems.map((p) => [p.type, (p as { dead?: number }).dead, (p as { rage?: boolean }).rage])).toEqual([['burst', 1, false], ['burst', 0, true]]);
  });

  it('an error with no click before it is its own row; the same error again and again is one row with a count', () => {
    const s = buildStory([ev('$error', 1, { message: 'boom' }), ev('$error', 3, { message: 'boom' }), ev('$error', 7, { message: 'boom' }), ev('$error', 8, { message: 'other' })], T0, 10_000);
    expect(s.rows.map((r) => r.type === 'error' && [r.message, r.count])).toEqual([['boom', 3], ['other', 1]]);
  });

  it('an error long after a click is not blamed on it', () => {
    const s = buildStory([ev('$autocapture', 1, { selector: 'a#x', tag: 'a' }), ev('$error', 3, { message: 'late' })], T0, 10_000);
    expect(types(s.rows)).toEqual(['click', 'error']);
  });

  it('a failed request with no click before it is a row of its own; successful ones are not told', () => {
    const s = buildStory([ev('$network', 1, { method: 'get', url: 'https://api.example/v1/items?x=1', status: 503 }), ev('$network', 2, { url: '/ok', status: 200 })], T0, 10_000);
    expect(s.rows).toEqual([expect.objectContaining({ type: 'request', request: { method: 'GET', path: 'api.example/v1/items', status: 503 } })]);
  });

  it('the same request failing again and again is one problem with a count, on its click or alone', () => {
    const pay = (s: number, status = 500) => ev('$network', s, { method: 'POST', url: '/api/pay', status });
    const click = (s: number) => ev('$autocapture', s, { selector: 'button#pay', tag: 'button' });
    const burst = buildStory([click(1), pay(1.1), click(1.5), pay(1.6), click(2), pay(2.1)], T0, 10_000);
    expect(burst.problems).toHaveLength(1);
    expect((burst.problems[0] as { request: unknown }).request).toEqual({ method: 'POST', path: '/api/pay', status: 500, count: 3 });
    // alone: folded within 5 s, on the same page, with the same answer
    const alone = buildStory([pay(1), pay(3), pay(4, 503), pay(20), ev('$pageview', 21, { url: 'https://a.example/x' }), pay(22)], T0, 30_000);
    expect(alone.problems.map((p) => (p as { request: { status: number; count?: number } }).request).map((r) => [r.status, r.count])).toEqual([[500, 2], [503, undefined], [500, undefined], [500, undefined]]);
  });

  it('a custom event with no click is a row; one fired by a click before or after it (same ms) is a line of that click', () => {
    const s = buildStory([ev('signup', 1), ev('buy', 2, { selector: 'button#b' }), ev('$autocapture', 2, { selector: 'button#b', tag: 'button', pt_event: 'buy' })], T0, 10_000);
    expect(types(s.rows)).toEqual(['event', 'click']);
    expect((s.rows[1] as { events: string[] }).events).toEqual(['buy']);
  });

  it('a pause longer than 20 s is told, but not over the span the server left out of a long session', () => {
    const evs = [ev('a', 0), ev('b', 30), ev('c', 100)];
    expect(types(buildStory(evs, T0, 100_000).rows)).toEqual(['event', 'idle', 'event', 'idle', 'event']);
    expect(types(buildStory(evs, T0, 100_000, { from: 30_000, to: 100_000 }).rows)).toEqual(['event', 'idle', 'event', 'event']);
    expect(types(buildStory([ev('a', 0), ev('b', 20)], T0, 30_000).rows)).toEqual(['event', 'event']); // exactly 20 s: not a pause
  });

  it('events with null props and dates that do not parse are skipped or survive, never throw', () => {
    const bad = [{ id: 'x', ts: 'nope', name: '$autocapture', distinctId: 'u', props: {} }, { id: 'y', ts: new Date(T0).toISOString(), name: '$error', distinctId: 'u', props: null }] as unknown as TimelineEvent[];
    expect(types(buildStory(bad, T0, 0).rows)).toEqual(['error']);
  });

  it('the last page lasts until the end of the session, even when the end is before it (clock skew)', () => {
    const s = buildStory([ev('$pageview', 5, { url: '/a' })], T0, 1000);
    expect(s.visits[0]).toMatchObject({ path: '/a', t: 5000, end: 5000 });
  });

  it('mobile screens are pages named after the screen', () => {
    const s = buildStory([ev('$screen', 0, { screen: 'Checkout' })], T0, 10_000);
    expect(s.visits[0].path).toBe('Checkout');
  });
});

describe('helpers', () => {
  it('targetOf: tag and readable words from the selector', () => {
    expect(targetOf('button#add-to-cart', 'button')).toEqual({ kind: 'button', label: 'add to cart' });
    expect(targetOf('div.card > a#seePlaidBasque')).toEqual({ kind: 'link', label: 'see plaid basque' });
    expect(targetOf('form#contact-form > label > textarea', 'textarea')).toEqual({ kind: 'field', label: null });
    expect(targetOf('span.free_shipping', 'span')).toEqual({ kind: 'other', label: 'free shipping' });
    expect(targetOf('', '')).toEqual({ kind: 'other', label: null });
    expect(targetOf('select#country').kind).toBe('field');
  });
  it('pathOf keeps the path only', () => {
    expect(pathOf('https://x.example/a/b?utm_source=y#top')).toBe('/a/b');
    expect(pathOf('https://x.example')).toBe('/');
    expect(pathOf('/cart?x=1')).toBe('/cart');
    expect(pathOf('')).toBe('');
  });
  it('a hash-routed app: each #/route is its own page, with its own scroll (the SDK keeps those hashes)', () => {
    expect(pathOf('https://shop.example/#/cart')).toBe('/#/cart');
    expect(pathOf('https://shop.example/app/#/checkout/pay')).toBe('/app/#/checkout/pay');
    expect(pathOf('https://shop.example/#top')).toBe('/'); // an anchor is not a page
    expect(pathOf('https://shop.example/#/a?b=1')).toBe('/'); // the SDK drops such hashes too
    const s = buildStory([
      ev('$pageview', 0, { url: 'https://shop.example/#/' }),
      ev('$pageview', 5, { url: 'https://shop.example/#/cart' }),
      ev('$pageview', 10, { url: 'https://shop.example/#/checkout' }),
      ev('$scroll_depth', 12, { url: 'https://shop.example/#/cart', max_pct: 40 }), // sent late, for the cart page
      ev('$scroll_depth', 13, { url: 'https://shop.example/#/checkout', max_pct: 90 }),
    ], T0, 20_000);
    expect(s.visits.map((v) => v.path)).toEqual(['/#/', '/#/cart', '/#/checkout']);
    expect(s.visits.map((v) => v.scroll)).toEqual([null, 40, 90]);
    const t = (k: string) => (k === 'sessions.journey.home' ? 'Home' : k);
    expect(s.visits.map((v) => pageName(t, v))).toEqual(['Home', '/#/cart', '/#/checkout']);
  });
  it('clock: whole seconds rounded down, like the player', () => {
    expect([0, 999, 1000, 28_600, 59_999, 3_600_000].map(clock)).toEqual(['0:00', '0:00', '0:01', '0:28', '0:59', '1:00:00']);
    expect(clock(-5)).toBe('0:00');
  });
  it('sourceOf: campaign, then utm source, then another site, else direct', () => {
    expect(sourceOf({ utm_campaign: 'winter', utm_source: 'mail' })).toEqual({ kind: 'campaign', campaign: 'winter', source: 'mail' });
    expect(sourceOf({ utm_source: 'mail' })).toEqual({ kind: 'utm', source: 'mail' });
    expect(sourceOf({ referrer: 'https://www.google.com/search?q=x', url: 'https://shop.example/' })).toEqual({ kind: 'referrer', host: 'google.com' });
    expect(sourceOf({ referrer: 'https://shop.example/a', url: 'https://shop.example/b' })).toEqual({ kind: 'direct' });
    expect(sourceOf({ referrer: 'not a url' })).toEqual({ kind: 'direct' });
    expect(sourceOf({})).toEqual({ kind: 'direct' });
  });
  it('indexAt finds the last item at or before a time', () => {
    const xs = [{ t: 0 }, { t: 10 }, { t: 10 }, { t: 20 }];
    expect([-1, 0, 9, 10, 15, 20, 99].map((t) => indexAt(xs, t))).toEqual([-1, 0, 0, 2, 2, 3, 3]);
    expect(indexAt([], 5)).toBe(-1);
  });
  it('labels match clicks within 300 ms either side, and a re-sent label replaces the old one', () => {
    const l = mergeLabels([{ t: 1000, text: 'Pay' }], [{ t: 5000, text: 'Send' }, { t: 1000, text: 'Pay now' }]);
    expect(l).toEqual([{ t: 1000, text: 'Pay now' }, { t: 5000, text: 'Send' }]);
    expect(labelAt(l, [1290])).toBe('Pay now');
    expect(labelAt(l, [710])).toBe('Pay now');
    expect(labelAt(l, [1301])).toBeNull();
    expect(labelAt(l, [3000, 4900])).toBe('Send');
    expect(labelAt([], [1])).toBeNull();
  });
  it('two clicks close together each get the label closest to them', () => {
    const l = [{ t: 1000, text: 'Add' }, { t: 1200, text: 'Pay' }];
    expect(labelAt(l, [1000])).toBe('Add');
    expect(labelAt(l, [1200])).toBe('Pay');
    expect(labelAt(l, [1090])).toBe('Add');
    expect(labelAt(l, [1110])).toBe('Pay');
    const bare = [{ t: 1000, text: '' }, { t: 1250, text: 'Pay' }]; // the first click was on something without a text
    expect(labelAt(bare, [1000])).toBeNull();
    expect(labelAt(bare, [1000, 1250])).toBe('Pay'); // a burst: the first of its clicks with a label
  });
});
