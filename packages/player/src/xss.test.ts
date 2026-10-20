import { describe, expect, it } from 'vitest';
import { DomEngine } from './dom-engine.js';

// SEC-07: recorded content must never execute. Two layers: the replay iframe has no allow-scripts,
// and rrweb rebuilds <script> as inert nodes. This test feeds hostile chunks and checks both.
const node = (id: number, tagName: string, attributes: Record<string, string>, childNodes: unknown[] = []) => ({ type: 2, id, tagName, attributes, childNodes });
const text = (id: number, textContent: string) => ({ type: 3, id, textContent });

function hostileChunk() {
  const ts = Date.now();
  const doc = {
    type: 0, id: 1, childNodes: [
      node(2, 'html', {}, [node(3, 'head', {}, [node(4, 'script', {}, [text(5, 'top.document.title+="PWNED-script"')])]),
        node(6, 'body', {}, [
          node(7, 'img', { src: 'x:x', onerror: 'top.document.title+="PWNED-onerror"' }),
          node(8, 'a', { href: 'javascript:top.document.title+="PWNED-href"' }, [text(9, 'click')]),
          node(10, 'div', { onclick: 'top.document.title+="PWNED-onclick"', onmouseover: 'top.document.title+="PWNED-hover"' }),
          node(11, 'iframe', { src: 'javascript:top.document.title+="PWNED-iframe"' }),
          node(12, 'iframe', { srcdoc: '<script>top.document.title+="PWNED-srcdoc"</script>' }),
        ])])],
  };
  return {
    first_ts: ts, last_ts: ts + 100,
    events: [
      { type: 4, data: { href: 'http://x', width: 800, height: 600 }, timestamp: ts },
      { type: 2, data: { node: doc, initialOffset: { top: 0, left: 0 } }, timestamp: ts + 1 },
      { type: 3, data: { source: 0, adds: [{ parentId: 6, nextId: null, node: node(20, 'script', {}, [text(21, 'top.document.title+="PWNED-added"')]) }], removes: [], texts: [], attributes: [] }, timestamp: ts + 50 },
    ],
  };
}

describe('player XSS', () => {
  it('never executes script, handlers or javascript: URLs from recorded data', async () => {
    const stage = document.body.appendChild(document.createElement('div'));
    // Positive control: this jsdom really runs scripts (a payload would change the title).
    const control = document.createElement('script');
    control.textContent = 'document.title = "ctrl"';
    document.body.append(control);
    expect(document.title).toBe('ctrl');
    const engine = new DomEngine(stage);
    engine.addChunk(0, hostileChunk());
    engine.seek(100); // applies the mutation adding a <script>
    engine.play();
    await new Promise((r) => setTimeout(r, 300));

    const frame = stage.querySelector('iframe') as HTMLIFrameElement;
    const doc = frame.contentDocument!;
    // 1. The replay iframe is sandboxed without allow-scripts (the real barrier in a browser; jsdom ignores it).
    expect(frame.getAttribute('sandbox') ?? '').not.toContain('allow-scripts');
    // 2. Nothing rebuilt is executable: no <script>, no on* handler, no javascript: URL.
    expect(doc.body.textContent).toContain('click'); // the hostile page did render
    expect(doc.querySelectorAll('script')).toHaveLength(0);
    for (const el of doc.querySelectorAll('*')) {
      for (const a of el.attributes) {
        expect(a.name.startsWith('on'), `${el.tagName}[${a.name}]`).toBe(false);
        expect(a.value.trim().toLowerCase().startsWith('javascript:'), `${el.tagName}[${a.name}]`).toBe(false);
      }
    }
    // 3. Poking the rebuilt DOM runs nothing.
    doc.querySelectorAll('*').forEach((el) => ['click', 'mouseover', 'error'].forEach((t) => el.dispatchEvent(new Event(t, { bubbles: true }))));
    expect(document.title).toBe('ctrl');
    engine.destroy();
  });
});

describe('sanitizeEvents', () => {
  it('cleans attribute mutations and obfuscated javascript: URLs', async () => {
    const { sanitizeEvents } = await import('./sanitize.js');
    const ev = [{ type: 3, data: { source: 0, adds: [], attributes: [{ id: 1, attributes: { onclick: 'x()', href: ' JaVa\tScript:alert(1)', class: 'ok' } }] } }];
    sanitizeEvents(ev);
    expect(ev[0].data.attributes[0].attributes).toEqual({ class: 'ok' });
  });
});
