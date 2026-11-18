import { describe, expect, it, vi } from 'vitest';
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

describe('player XSS: canvas (SEC-07)', () => {
  it('only decodes strictly validated raster images and never gives the inner iframe allow-scripts', async () => {
    // Distinct PNG fixtures: the snapshot of canvas 8 and the frame of canvas 7 must each reach the decoder exactly once.
    const pngBytes = (tag: number) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, tag];
    const SNAP = btoa(String.fromCharCode(...pngBytes(1))), FRAME = btoa(String.fromCharCode(...pngBytes(2)));
    const SVG = btoa('<svg xmlns="http://www.w3.org/2000/svg" onload="top.document.title+=\'PWNED-svg\'"/>');
    const frame = (id: number, type: string, base64: string) => ({ source: 9, id, type: 0, commands: [
      { property: 'clearRect', args: [0, 0, 10, 10] },
      { property: 'drawImage', args: [{ rr_type: 'ImageBitmap', args: [{ rr_type: 'Blob', type, data: [{ rr_type: 'ArrayBuffer', base64 }] }] }, 0, 0] }] });
    const blobs: Blob[] = [];
    vi.stubGlobal('createImageBitmap', vi.fn(async (b: Blob) => { blobs.push(b); return { close() {} }; }));
    const ts = Date.now();
    const canvas = (id: number, rr_dataURL: string) => node(id, 'canvas', { width: '10', height: '10', rr_dataURL });
    const chunk = { first_ts: ts, last_ts: ts + 100, events: [
      { type: 4, data: { href: 'http://x', width: 800, height: 600 }, timestamp: ts },
      { type: 2, timestamp: ts + 1, data: { initialOffset: { top: 0, left: 0 }, node: { type: 0, id: 1, childNodes: [node(2, 'html', {}, [node(3, 'head', {}), node(4, 'body', {}, [
        // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- XSS payloads on purpose: the test checks none of them runs
        canvas(5, `data:image/svg+xml;base64,${SVG}`), canvas(6, 'javascript:top.document.title+="PWNED-js"'), canvas(7, `data:text/html;base64,${btoa('<script>top.document.title+="PWNED-html"</script>')}`), canvas(8, `data:image/png;base64,${SNAP}`)])])] } } },
      { type: 3, timestamp: ts + 10, data: frame(5, 'image/svg+xml', SVG) },
      { type: 3, timestamp: ts + 11, data: frame(6, 'image/png', SVG) },
      { type: 3, timestamp: ts + 12, data: { source: 9, id: 7, type: 0, commands: [{ property: 'constructor', args: [] }, { property: 'drawImage', args: [{ rr_type: 'Worker', args: ['data:text/javascript,1'] }] }] } },
      { type: 3, timestamp: ts + 13, data: frame(7, 'image/png', FRAME) },
      { type: 3, timestamp: ts + 50, data: { source: 1, positions: [{ x: 1, y: 1, id: 4, timeOffset: 0 }] } },
    ] };
    document.title = 'ctrl';
    const stage = document.body.appendChild(document.createElement('div'));
    const engine = new DomEngine(stage);
    try {
      engine.addChunk(0, chunk);
      engine.seek(100);
      await new Promise((r) => setTimeout(r, 100));
      const frameEl = stage.querySelector('iframe') as HTMLIFrameElement;
      expect(frameEl.getAttribute('sandbox')).toBe('allow-same-origin');
      // Only the PNG snapshot of canvas 8 and the PNG frame of canvas 7 were decoded, each once; the SVG labelled
      // image/png (canvas 6) never was.
      const decoded = await Promise.all(blobs.map(async (b) => [b.type, btoa(String.fromCharCode(...new Uint8Array(await b.arrayBuffer())))]));
      expect(decoded.sort()).toEqual([['image/png', SNAP], ['image/png', FRAME]].sort());
      // rrweb never saw rr_dataURL (it would load it through an <img> of the inner document).
      for (const c of frameEl.contentDocument!.querySelectorAll('canvas')) expect(c.hasAttribute('rr_dataURL')).toBe(false);
      expect(frameEl.contentDocument!.querySelectorAll('img')).toHaveLength(0);
      expect(document.title).toBe('ctrl');
    } finally {
      engine.destroy();
      vi.unstubAllGlobals();
    }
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
