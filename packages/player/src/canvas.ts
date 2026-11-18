// Canvas replay without UNSAFE_replayCanvas (SEC-07, see docs/replay-canvas.md).
// rrweb's own applicator needs allow-scripts on the inner iframe and interprets recorded property / constructor names.
// Here recorded data is only ever treated as a raster image: strictly validated, decoded in the player realm with
// createImageBitmap, and drawn with drawImage on the inner <canvas> (a plain method call, nothing runs in the frame).

export type ImageMime = 'image/webp' | 'image/png' | 'image/jpeg';
export interface CanvasImage { type: ImageMime; bytes: Uint8Array }

/** Decoded size cap per image: a 4K frame in WebP/JPEG stays far below it. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAGIC: Record<ImageMime, (b: Uint8Array) => boolean> = {
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/webp': (b) => String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP',
};
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const DATA_URL_PREFIX = /^data:(image\/(?:webp|png|jpeg));base64,/;

/** base64 of a WebP/PNG/JPEG image, checked down to the magic number; anything else is null. */
export function decodeImage(type: unknown, b64: unknown): CanvasImage | null {
  if (typeof type !== 'string' || !Object.hasOwn(MAGIC, type) || typeof b64 !== 'string') return null;
  if (b64.length % 4 !== 0 || b64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 || !BASE64.test(b64)) return null;
  let bin: string;
  try { bin = atob(b64); } catch { return null; }
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.length >= 12 && MAGIC[type as ImageMime](bytes) ? { type: type as ImageMime, bytes } : null;
}

/** Exactly `data:image/(webp|png|jpeg);base64,<data>`: no parameters, no SVG, no other scheme. */
export function parseImageDataUrl(u: unknown): CanvasImage | null {
  if (typeof u !== 'string') return null;
  const m = DATA_URL_PREFIX.exec(u);
  return m ? decodeImage(m[1], u.slice(m[0].length)) : null;
}

const obj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * A frame recorded with `recordCanvas` + `sampling.canvas` (rrweb FPS mode): `clearRect` then `drawImage` of
 * `ImageBitmap(Blob([ArrayBuffer(base64)]))` at 0,0 on a 2D context. Any other shape (rrweb's per-call mutation
 * mode, WebGL, other property names or rr_types) is refused.
 */
export function parseCanvasFrame(d: unknown): { id: number; image: CanvasImage } | null {
  if (!obj(d) || d.source !== 9 || !Number.isInteger(d.id) || d.type !== 0 || !Array.isArray(d.commands) || d.commands.length !== 2) return null;
  const [clear, draw] = d.commands as unknown[];
  if (!obj(clear) || clear.property !== 'clearRect' || !obj(draw) || draw.property !== 'drawImage' || !Array.isArray(draw.args) || draw.args.length !== 3) return null;
  const [bitmap, x, y] = draw.args as unknown[];
  if (x !== 0 || y !== 0 || !obj(bitmap) || bitmap.rr_type !== 'ImageBitmap' || !Array.isArray(bitmap.args) || bitmap.args.length !== 1) return null;
  const blob = bitmap.args[0];
  if (!obj(blob) || blob.rr_type !== 'Blob' || !Array.isArray(blob.data) || blob.data.length !== 1) return null;
  const buf = blob.data[0];
  if (!obj(buf) || buf.rr_type !== 'ArrayBuffer') return null;
  const image = decodeImage(blob.type, buf.base64);
  return image && { id: d.id as number, image };
}

type Bitmap = CanvasImageSource & { close?(): void };
type Canvas2D = { nodeName: string; width: number; height: number; getContext(t: '2d'): Pick<CanvasRenderingContext2D, 'clearRect' | 'drawImage'> | null };
const isCanvas = (n: unknown): n is Canvas2D => obj(n) && (n as { nodeName?: unknown }).nodeName === 'CANVAS' && typeof (n as { getContext?: unknown }).getContext === 'function';

/** Raster decoders only (the type is one of the three validated above): nothing here can run script. */
export const decodeBitmap = (img: CanvasImage): Promise<Bitmap> => createImageBitmap(new Blob([img.bytes as BlobPart], { type: img.type }));

/**
 * Paints the latest image of each canvas. Seeking re-casts many frames synchronously: they are coalesced and only the
 * last one per canvas is kept. One decode at most is in flight per canvas: frames arriving meanwhile replace the queued
 * one, and the decoded frame is painted before the next decode starts, so playback advances even when decoding is
 * slower than the frame rate. A decode begun before a reset (seek, rebuilt DOM) is dropped.
 */
export class CanvasPainter {
  private pending = new Map<number, CanvasImage>();
  private busy = new Set<number>();
  private epoch = 0;
  private scheduled = false;
  private dead = false;

  constructor(
    private resolve: (id: number) => unknown,
    private decode: (img: CanvasImage) => Promise<Bitmap> = decodeBitmap,
    private schedule: (f: () => void) => void = (f) => { setTimeout(f, 0); },
  ) {}

  push(id: number, image: CanvasImage) {
    if (this.dead) return;
    this.pending.set(id, image);
    if (!this.scheduled && !this.busy.has(id)) { this.scheduled = true; this.schedule(() => void this.flush()); }
  }

  /** The DOM was rebuilt (full snapshot / seek): forget queued and in-flight frames. */
  reset() { this.pending.clear(); this.epoch++; }
  destroy() { this.dead = true; this.reset(); }

  /** Starts decoding the queued frame of every idle canvas; resolves when their queues are drained. */
  async flush(): Promise<void> {
    this.scheduled = false;
    await Promise.all([...this.pending.keys()].filter((id) => !this.busy.has(id)).map((id) => this.drain(id)));
  }

  private async drain(id: number) {
    this.busy.add(id);
    try {
      for (let image = this.pending.get(id); image && !this.dead; image = this.pending.get(id)) {
        this.pending.delete(id);
        await this.paint(id, image);
      }
    } finally { this.busy.delete(id); }
  }

  private async paint(id: number, image: CanvasImage) {
    const epoch = this.epoch;
    let bmp: Bitmap;
    try { bmp = await this.decode(image); } catch { return; } // corrupt image: skipped
    try {
      if (this.dead || epoch !== this.epoch) return;
      const c = this.resolve(id);
      if (!isCanvas(c)) return;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0);
    } catch { /* detached canvas, context lost: nothing to draw on */ } finally { bmp.close?.(); }
  }
}
