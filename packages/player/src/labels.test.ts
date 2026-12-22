import { describe, expect, it } from 'vitest';
import { LabelIndex, labelBatches, plain } from './labels.js';
import { LABELS_BATCH } from './messages.js';
import { DomEngine } from './dom-engine.js';

// rrweb serialized nodes: Document=0, Element=2, Text=3.
const el = (id: number, tagName: string, attributes: Record<string, unknown> = {}, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes, childNodes });
const text = (id: number, textContent: string) => ({ type: 3, id, textContent });
const full = (ts: number, body: unknown[]) => ({ type: 2, timestamp: ts, data: { node: { type: 0, id: 1, childNodes: [el(2, 'html', {}, [el(3, 'head'), el(4, 'body', {}, body)])] } } });
const click = (ts: number, id: number) => ({ type: 3, timestamp: ts, data: { source: 2, type: 2, id, x: 1, y: 1 } });
const mutation = (ts: number, data: Record<string, unknown>) => ({ type: 3, timestamp: ts, data: { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data } });

function labels(events: unknown[], origin = 1000) {
  const idx = new LabelIndex();
  idx.apply(events, origin);
  return idx.take();
}

describe('click labels read in the recorded page', () => {
  it('a button: its text; a click on the text node or an inner span gives the button', () => {
    const page = full(1000, [el(10, 'button', { id: 'pay' }, [el(11, 'span', {}, [text(12, '  Pay\n now ')])])]);
    expect(labels([page, click(1500, 10), click(1600, 12), click(1700, 11)])).toEqual([
      { t: 500, text: 'Pay now' }, { t: 600, text: 'Pay now' }, { t: 700, text: 'Pay now' },
    ]);
  });

  it('inline pieces join like the rendered text; blocks are kept apart', () => {
    const page = full(1000, [
      el(10, 'a', {}, [text(11, 'Cart ('), el(12, 'span', {}, [text(13, '2')]), text(14, ')')]),
      el(20, 'button', {}, [el(21, 'div', {}, [text(22, 'Pay')]), el(23, 'div', {}, [text(24, 'now')])]),
    ]);
    expect(labels([page, click(1100, 10), click(1200, 20)]).map((l) => l.text)).toEqual(['Cart (2)', 'Pay now']);
  });

  it('aria-label wins; an image link gives its alt text', () => {
    const page = full(1000, [el(10, 'button', { 'aria-label': 'Close the cart' }, [text(11, '×')]), el(20, 'a', { href: '/' }, [el(21, 'img', { alt: 'Home' })])]);
    expect(labels([page, click(1100, 10), click(1200, 21)]).map((l) => l.text)).toEqual(['Close the cart', 'Home']);
  });

  it('a field: what the page says about it (label, placeholder), never what the visitor typed', () => {
    const page = full(1000, [
      el(10, 'input', { type: 'text', placeholder: 'Promo code', value: 'SECRET-CODE' }),
      el(11, 'input', { type: 'password', value: 'hunter2' }),
      el(12, 'input', { type: 'submit', value: 'Send' }),
      el(13, 'textarea', { 'aria-label': 'Message' }, [text(14, 'my private message')]),
    ]);
    const out = labels([page, click(1100, 10), click(1200, 11), click(1300, 12), click(1400, 13)]);
    expect(out.map((l) => l.text)).toEqual(['Promo code', '', 'Send', 'Message']); // the click on the unnamed field is reported, without a text
    expect(JSON.stringify(out)).not.toMatch(/SECRET|hunter2|private/);
  });

  it('a field without a name of its own takes the label of the page: around it, pointing at it, or by reference', () => {
    const page = full(1000, [
      el(10, 'label', {}, [text(11, 'Card number *'), el(12, 'input', { type: 'text', value: '4242' })]),
      el(20, 'label', { for: 'mail' }, [text(21, 'E-mail:')]),
      el(22, 'div', {}, [el(23, 'input', { id: 'mail', placeholder: 'you@example.com' })]),
      el(30, 'span', { id: 'q' }, [text(31, 'Quantity')]), el(32, 'input', { 'aria-labelledby': 'missing q' }),
      el(40, 'label', {}, [text(41, 'Country '), el(42, 'select', {}, [el(43, 'option', {}, [text(44, 'France')]), el(45, 'option', {}, [text(46, 'Spain')])])]),
      el(50, 'label', {}, [text(51, 'Notes'), el(52, 'textarea', {}, [text(53, 'leave it with my neighbour')])]),
    ]);
    const out = labels([page, click(1100, 12), click(1200, 23), click(1300, 32), click(1400, 42), click(1500, 52)]);
    expect(out.map((l) => l.text)).toEqual(['Card number', 'E-mail', 'Quantity', 'Country', 'Notes']);
    expect(JSON.stringify(out)).not.toMatch(/4242|France|neighbour/);
  });

  it('a masked or empty label is no name: the placeholder is used, or nothing', () => {
    const page = full(1000, [
      el(10, 'label', {}, [text(11, '**** ******'), el(12, 'input', { placeholder: 'Search' })]),
      el(20, 'label', {}, [el(21, 'input', { type: 'text' })]),
      el(30, 'label', { for: '' }, [text(31, 'Nothing')]), el(32, 'input', { id: '' }),
    ]);
    expect(labels([page, click(1100, 12), click(1200, 21), click(1300, 32)]).map((l) => l.text)).toEqual(['Search', '', '']);
  });

  it('masked text stays masked: a label made only of mask characters gives no label', () => {
    const page = full(1000, [el(10, 'button', {}, [text(11, '******')]), el(12, 'a', {}, [text(13, '•••• ••')])]);
    expect(labels([page, click(1100, 10), click(1200, 12)])).toEqual([{ t: 100, text: '' }, { t: 200, text: '' }]);
  });

  it('masked values and texts (what the web SDK records) fall back to the title or alt', () => {
    // The SheepTrack SDK replaces every input value with '****' and masked text with '*' characters.
    const page = full(1000, [
      el(10, 'input', { type: 'submit', value: '********', title: 'Send the form' }),
      el(11, 'input', { type: 'button', value: '****' }),
      el(12, 'button', { title: 'Pay now' }, [text(13, '******')]),
      el(14, 'a', { 'aria-label': '****' }, [text(15, 'Help')]),
      el(16, 'input', { type: 'text', 'aria-label': '***', placeholder: 'Your e-mail', value: '****' }),
    ]);
    const out = labels([page, click(1100, 10), click(1200, 11), click(1300, 12), click(1400, 14), click(1500, 16)]);
    expect(out.map((l) => l.text)).toEqual(['Send the form', '', 'Pay now', 'Help', 'Your e-mail']);
  });

  it('a click on a container (a card, the page) gives no label, unless it has its own aria-label', () => {
    const long = 'Lorem ipsum dolor sit amet '.repeat(10);
    const card = full(1000, [el(10, 'div', { 'aria-label': 'Winter offer' }, [el(11, 'p', {}, [text(12, long)])])]);
    expect(labels([card, click(1100, 10)]).map((l) => l.text)).toEqual(['Winter offer']);
  });

  it('a click on a container without a label gives no label', () => {
    const long = 'Lorem ipsum dolor sit amet '.repeat(10);
    const page = full(1000, [el(10, 'div', { class: 'card' }, [el(11, 'p', {}, [text(12, long)])])]);
    expect(labels([page, click(1100, 10), click(1200, 4)]).map((l) => l.text)).toEqual(['', '']);
  });

  it('follows mutations: added nodes, text changes, attribute changes, removed nodes', () => {
    const page = full(1000, [el(10, 'div', {}, [])]);
    const events = [
      page,
      mutation(1100, { adds: [{ parentId: 10, node: el(20, 'button', {}, [text(21, 'Add to cart')]) }] }),
      click(1200, 20),
      mutation(1300, { texts: [{ id: 21, value: 'Added' }] }),
      click(1400, 20),
      mutation(1500, { attributes: [{ id: 20, attributes: { 'aria-label': 'Remove from cart' } }] }),
      click(1600, 20),
      mutation(1700, { removes: [{ parentId: 10, id: 20 }] }),
      click(1800, 20),
      click(1900, 21),
    ];
    expect(labels(events)).toEqual([{ t: 200, text: 'Add to cart' }, { t: 400, text: 'Added' }, { t: 600, text: 'Remove from cart' }, { t: 800, text: '' }, { t: 900, text: '' }]);
  });

  it('a new full snapshot replaces the page', () => {
    const events = [full(1000, [el(10, 'button', {}, [text(11, 'Old')])]), full(2000, [el(10, 'a', {}, [text(11, 'New')])]), click(2100, 10)];
    expect(labels(events)).toEqual([{ t: 1100, text: 'New' }]);
  });

  it('scripts and styles are not text; unknown nodes and junk events are ignored', () => {
    const page = full(1000, [el(10, 'button', {}, [el(11, 'style', {}, [text(12, '.x{color:red}')]), text(13, 'OK')])]);
    expect(labels([null, 3, { type: 3 }, { type: 3, timestamp: 5, data: { source: 2, type: 2, id: 'x' } }, page, click(1100, 999), click(1200, 10)])).toEqual([{ t: 100, text: '' }, { t: 200, text: 'OK' }]);
  });

  it('take() returns only the labels found since the last call', () => {
    const idx = new LabelIndex();
    idx.apply([full(1000, [el(10, 'button', {}, [text(11, 'Go')])]), click(1100, 10)], 1000);
    expect(idx.take()).toHaveLength(1);
    expect(idx.take()).toHaveLength(0);
    idx.apply([click(1200, 10)], 1000);
    expect(idx.take()).toEqual([{ t: 200, text: 'Go' }]);
  });

  it('a deep page does not overflow the stack', () => {
    let node: unknown = text(100_000, 'deep');
    for (let i = 0; i < 20_000; i++) node = el(50_000 + i, 'div', {}, [node]);
    expect(() => labels([full(1000, [node]), click(1100, 50_000)])).not.toThrow();
  });
});

describe('label batches', () => {
  it('splits the labels into messages of at most LABELS_BATCH, nothing lost, order kept', () => {
    const many = Array.from({ length: 2 * LABELS_BATCH + 1 }, (_, i) => ({ t: i, text: 'x' }));
    const b = labelBatches(many);
    expect(b.map((x) => x.length)).toEqual([LABELS_BATCH, LABELS_BATCH, 1]);
    expect(b.flat()).toEqual(many);
    expect(labelBatches(many.slice(0, LABELS_BATCH))).toHaveLength(1);
    expect(labelBatches([])).toEqual([]);
    expect(LABELS_BATCH).toBeLessThanOrEqual(5000); // the dashboard cap (LABELS_MAX in player-protocol.ts)
  });
});

describe('plain label text', () => {
  it('collapses whitespace and drops control and invisible characters (bidi overrides, zero width)', () => {
    expect(plain('  a\tb\n\u0000c\u202eevil\u200b ')).toBe('a b c evil');
  });
  it('cuts at 80 whole characters, never half an emoji', () => {
    const s = '😀'.repeat(100);
    const out = plain(s);
    expect(Array.from(out)).toHaveLength(80);
    expect(out.endsWith('…')).toBe(true);
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/); // no lone high surrogate
    expect(plain('x'.repeat(80))).toBe('x'.repeat(80));
    expect(Array.from(plain('x'.repeat(81)))).toHaveLength(80);
  });
  it('HTML stays text', () => {
    expect(plain('<img src=x onerror=alert(1)>')).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('DomEngine labels', () => {
  it('reports the labels of the clicks in each chunk, relative to the replay origin', () => {
    const stage = document.body.appendChild(document.createElement('div'));
    const engine = new DomEngine(stage);
    try {
      const ts = Date.now();
      engine.addChunk(0, { first_ts: ts, last_ts: ts + 2000, events: [{ type: 4, data: { href: 'http://x', width: 800, height: 600 }, timestamp: ts }, full(ts + 1, [el(10, 'button', {}, [text(11, 'Pay')])]), click(ts + 1500, 10)] });
      expect(engine.takeLabels()).toEqual([{ t: 1500, text: 'Pay' }]);
      expect(engine.takeLabels()).toEqual([]);
    } finally { engine.destroy(); }
  });
});
