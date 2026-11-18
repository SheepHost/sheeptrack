import { describe, expect, it, vi } from 'vitest';
import { CanvasPainter, decodeImage, parseCanvasFrame, parseImageDataUrl, type CanvasImage } from './canvas.js';
import { sanitizeEvents } from './sanitize.js';

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2];
const JPEG = [0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1];
const WEBP = [...'RIFF'].map((c) => c.charCodeAt(0)).concat([10, 0, 0, 0], [...'WEBPVP8 '].map((c) => c.charCodeAt(0)));
const SVG = [...'<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>'].map((c) => c.charCodeAt(0));

const frame = (type: string, base64: string, extra: Record<string, unknown> = {}) => ({
  source: 9, id: 7, type: 0,
  commands: [
    { property: 'clearRect', args: [0, 0, 100, 50] },
    { property: 'drawImage', args: [{ rr_type: 'ImageBitmap', args: [{ rr_type: 'Blob', type, data: [{ rr_type: 'ArrayBuffer', base64 }] }] }, 0, 0] },
  ],
  ...extra,
});

describe('decodeImage / parseImageDataUrl', () => {
  it('accepts webp, png and jpeg with the right magic number', () => {
    expect(parseImageDataUrl(`data:image/webp;base64,${b64(WEBP)}`)?.type).toBe('image/webp');
    expect(parseImageDataUrl(`data:image/png;base64,${b64(PNG)}`)?.bytes).toEqual(new Uint8Array(PNG));
    expect(parseImageDataUrl(`data:image/jpeg;base64,${b64(JPEG)}`)?.type).toBe('image/jpeg');
  });

  it.each([
    ['javascript: URL', 'javascript:alert(1)'],
    ['text/html data URL', `data:text/html;base64,${btoa('<script>alert(1)</script>')}`],
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- hostile SVG on purpose: the test checks it is refused
    ['svg+xml data URL', `data:image/svg+xml;base64,${b64(SVG)}`],
    ['svg+xml, not base64', 'data:image/svg+xml,<svg onload=alert(1)>'],
    ['non base64 png', `data:image/png,${String.fromCharCode(...PNG)}`],
    ['mime parameters', `data:image/png;charset=utf-8;base64,${b64(PNG)}`],
    ['upper-case / spaced scheme', ` DATA:image/png;base64,${b64(PNG)}`],
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- hostile SVG on purpose: the test checks it is refused
    ['svg labelled as png', `data:image/png;base64,${b64(SVG)}`],
    ['jpeg bytes labelled webp', `data:image/webp;base64,${b64(JPEG)}`],
    ['bad base64 alphabet', 'data:image/png;base64,iVBORw0KGgo-_AAA'],
    ['trailing junk', `data:image/png;base64,${b64(PNG)}"><script>`],
    ['http URL', 'https://evil.example/x.png'],
    ['not a string', { toString: () => `data:image/png;base64,${b64(PNG)}` }],
  ])('refuses %s', (_n, url) => {
    expect(parseImageDataUrl(url)).toBeNull();
  });

  it('refuses oversized images without decoding them', () => {
    expect(decodeImage('image/png', 'A'.repeat(6 * 1024 * 1024))).toBeNull();
  });
});

describe('parseCanvasFrame', () => {
  it('reads an rrweb FPS-mode frame', () => {
    expect(parseCanvasFrame(frame('image/webp', b64(WEBP)))).toEqual({ id: 7, image: { type: 'image/webp', bytes: new Uint8Array(WEBP) } });
  });

  it.each([
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- hostile SVG on purpose: the test checks it is refused
    ['svg+xml blob', frame('image/svg+xml', b64(SVG))],
    ['html blob', frame('text/html', btoa('<script>alert(1)</script>'))],
    // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag -- hostile SVG on purpose: the test checks it is refused
    ['svg labelled png', frame('image/png', b64(SVG))],
    ['webgl context', frame('image/png', b64(PNG), { type: 1 })],
    ['other source', frame('image/png', b64(PNG), { source: 0 })],
    ['non-integer id', frame('image/png', b64(PNG), { id: '7' })],
    ['arbitrary property (rrweb mutation mode)', frame('image/png', b64(PNG), { commands: [{ property: 'clearRect', args: [] }, { property: 'constructor', args: [] }] })],
    ['arbitrary constructor', frame('image/png', b64(PNG), { commands: [{ property: 'clearRect', args: [0, 0, 1, 1] }, { property: 'drawImage', args: [{ rr_type: 'Worker', args: ['data:text/javascript,alert(1)'] }, 0, 0] }] })],
    ['image by URL', frame('image/png', b64(PNG), { commands: [{ property: 'clearRect', args: [0, 0, 1, 1] }, { property: 'drawImage', args: [{ rr_type: 'HTMLImageElement', src: 'javascript:alert(1)' }, 0, 0] }] })],
    ['extra command', frame('image/png', b64(PNG), { commands: [...frame('image/png', b64(PNG)).commands, { property: 'fillText', args: ['x', 0, 0] }] })],
  ])('refuses %s', (_n, d) => {
    expect(parseCanvasFrame(d)).toBeNull();
  });
});

describe('CanvasPainter', () => {
  const img = (n: number): CanvasImage => ({ type: 'image/png', bytes: new Uint8Array([n]) });
  function fakeCanvas() {
    const ctx = { clearRect: vi.fn(), drawImage: vi.fn() };
    return { canvas: { nodeName: 'CANVAS', width: 100, height: 50, getContext: () => ctx }, ctx };
  }

  it('decodes only the latest frame per canvas and draws it at 0,0', async () => {
    const { canvas, ctx } = fakeCanvas();
    const decode = vi.fn(async (i: CanvasImage) => ({ n: i.bytes[0], close: vi.fn() }) as unknown as ImageBitmap);
    const p = new CanvasPainter(() => canvas, decode, () => {});
    for (let i = 0; i < 50; i++) p.push(1, img(i)); // a seek re-casting many frames
    await p.flush();
    expect(decode).toHaveBeenCalledTimes(1);
    expect(ctx.clearRect).toHaveBeenCalledWith(0, 0, 100, 50);
    expect((ctx.drawImage.mock.calls[0][0] as unknown as { n: number }).n).toBe(49);
    expect(ctx.drawImage.mock.calls[0].slice(1)).toEqual([0, 0]);
  });

  it('drops a decode that finishes after a reset or a newer frame', async () => {
    const { canvas, ctx } = fakeCanvas();
    let release!: () => void;
    const slow = new Promise<void>((r) => { release = r; });
    const p = new CanvasPainter(() => canvas, async (i) => { if (i.bytes[0] === 0) await slow; return {} as ImageBitmap; }, () => {});
    p.push(1, img(0));
    const first = p.flush();
    p.reset();
    release();
    await first;
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });

  it('keeps one decode in flight per canvas and paints each completed frame when decoding is slower than frames', async () => {
    const { canvas, ctx } = fakeCanvas();
    const releases: (() => void)[] = [];
    let inFlight = 0, maxInFlight = 0;
    const decode = vi.fn(async (i: CanvasImage) => {
      inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise<void>((r) => releases.push(r));
      inFlight--;
      return { n: i.bytes[0] } as unknown as ImageBitmap;
    });
    const p = new CanvasPainter(() => canvas, decode, () => {});
    const tick = () => new Promise((r) => setTimeout(r, 0));
    p.push(1, img(0));
    const done = p.flush();
    await tick();
    for (let i = 1; i <= 5; i++) p.push(1, img(i)); // frames keep arriving while frame 0 decodes
    releases.shift()!();
    await tick();
    expect(ctx.drawImage).toHaveBeenCalledTimes(1); // frame 0 painted, not dropped for being stale
    expect((ctx.drawImage.mock.calls[0][0] as unknown as { n: number }).n).toBe(0);
    p.push(1, img(6));
    releases.shift()!(); // the newest queued frame (5) was decoding; 6 replaces nothing in flight
    await tick();
    releases.shift()!();
    await done;
    expect(decode.mock.calls.map(([i]) => i.bytes[0])).toEqual([0, 5, 6]);
    expect(ctx.drawImage.mock.calls.map(([b]) => (b as unknown as { n: number }).n)).toEqual([0, 5, 6]);
    expect(maxInFlight).toBe(1);
  });

  it('ignores ids that are not canvases and decode failures', async () => {
    const div = { nodeName: 'DIV', getContext: vi.fn() };
    const p = new CanvasPainter(() => div, async () => ({}) as ImageBitmap, () => {});
    p.push(1, img(1));
    await p.flush();
    expect(div.getContext).not.toHaveBeenCalled();
    const { canvas, ctx } = fakeCanvas();
    const q = new CanvasPainter(() => canvas, async () => { throw new Error('corrupt'); }, () => {});
    q.push(1, img(1));
    await q.flush();
    expect(ctx.drawImage).not.toHaveBeenCalled();
  });
});

describe('sanitizeEvents canvas snapshots', () => {
  it('tolerates malformed nodes (non-object attributes, non-string tag) and keeps cleaning the rest', () => {
    const url = `data:image/png;base64,${b64(PNG)}`;
    const ev = { type: 2, data: { node: { type: 2, id: 1, tagName: 5, attributes: 1, childNodes: [
      { type: 2, id: 2, tagName: { toString: null }, attributes: { rr_dataURL: url }, childNodes: [] },
      { type: 2, id: 3, tagName: 'canvas', attributes: { rr_dataURL: url, onclick: 'x()' }, childNodes: [] },
    ] } } };
    const mut = { type: 3, data: { source: 0, adds: 7, attributes: [{ id: 3, attributes: 'x' }] } };
    const seen: number[] = [];
    expect(() => sanitizeEvents([ev, mut], undefined, (_e, id) => seen.push(id))).not.toThrow();
    expect(seen).toEqual([3]);
    expect(ev.data.node.childNodes[0].attributes).toEqual({});
    expect(ev.data.node.childNodes[1].attributes).toEqual({});
  });

  it('moves rr_dataURL out of canvas nodes and drops it elsewhere', () => {
    const url = `data:image/webp;base64,${b64(WEBP)}`;
    const ev = { type: 2, data: { node: { type: 2, id: 1, tagName: 'div', attributes: {}, childNodes: [
      { type: 2, id: 2, tagName: 'canvas', attributes: { rr_dataURL: url, width: '100' }, childNodes: [] },
      { type: 2, id: 3, tagName: 'img', attributes: { rr_dataURL: 'data:image/svg+xml,<svg/>' }, childNodes: [] },
    ] } } };
    const seen: [object, number, unknown][] = [];
    sanitizeEvents([ev], undefined, (e, id, u) => seen.push([e, id, u]));
    expect(seen).toEqual([[ev, 2, url]]);
    const [canvas, image] = ev.data.node.childNodes;
    expect(canvas.attributes).toEqual({ width: '100' });
    expect(image.attributes).toEqual({});
  });
});
