# Replay: canvas and iframes (study)

Status: canvas replay **is possible without weakening SEC-07**, through a player-side applicator that does not use
rrweb's canvas code. Cross-origin iframes are an opt-in SDK option; the player replays them without widening any sandbox.

Versions studied: `rrweb` and `@rrweb/replay` `2.0.0-alpha.20` (pinned in `packages/sdk-web` and `packages/player`).

## 1. What rrweb records in "image" mode

`record({ recordCanvas: true, sampling: { canvas: N }, dataURLOptions: { type: 'image/webp', quality } })`

- **Full snapshot / added nodes**: every non-blank **2D** `<canvas>` gets an `rr_dataURL` attribute,
  `canvas.toDataURL(type, quality)`, i.e. `data:image/webp;base64,...` (or PNG when the browser cannot encode WebP).
  The pinned serializer does not do it for a canvas with a known WebGL context: such a canvas has no image in a full
  snapshot (see the limitation in section 3).
- **Frames** (`CanvasManager.initCanvasFPSObserver`): at most `N` times per second, for every canvas not matched by
  `blockClass` / `blockSelector`, rrweb takes `createImageBitmap(canvas)`, sends it to an inline Web Worker which
  re-encodes it with `OffscreenCanvas.convertToBlob(dataURLOptions)` and returns base64. Identical consecutive frames
  are dropped by the worker. The event is an `IncrementalSnapshot` with `source: CanvasMutation (9)`:

  ```js
  { source: 9, id, type: 0 /* 2D */, commands: [
    { property: 'clearRect', args: [0, 0, width, height] },
    { property: 'drawImage', args: [{ rr_type: 'ImageBitmap', args: [{ rr_type: 'Blob', type: 'image/webp',
        data: [{ rr_type: 'ArrayBuffer', base64: '...' }] }] }, 0, 0] },
  ] }
  ```

  In this mode every frame is a complete image: only the latest frame of a canvas matters.
- The worker is created from a `blob:` URL (fallback: `data:` URL). A host page whose CSP forbids `blob:` workers gets
  no canvas frames; the rest of the recording is unaffected (the SDK retries `record()` without canvas if it throws).
- The worker code is already part of `rrweb`'s `record()` bundle whether `recordCanvas` is on or not: enabling it does
  not change the SDK size.

## 2. How `@rrweb/replay` replays it, and why we do not use it

- `Replayer.applyIncremental` returns immediately for `CanvasMutation` unless `UNSAFE_replayCanvas` is set.
- With `UNSAFE_replayCanvas: true`, `createIframe()` adds **`allow-scripts`** to the inner iframe sandbox. That alone
  violates SEC-07: recorded markup would run in a frame that is same-origin with the player.
- The applicator itself (`canvasMutation` / `deserializeArg`) is a generic RPC driven by recorded data, executed in the
  **player realm** (which does run scripts):
  - `ctx[mutation.property].apply(ctx, args)` with any property name taken from the recording;
  - `new window[arg.rr_type](...args)` with any global constructor name (`Worker`, `WebSocket`, `EventSource`,
    `Function`...) taken from the recording;
  - `{ src }` arguments become `new Image().src = <any URL>` (network beacons).
  Even with the iframe sandbox intact, a forged chunk could make the player construct arbitrary objects. The player
  CSP (`default-src 'none'`) blocks most of them, but this is not code we want to trust.
- `rr_dataURL` in snapshots is rebuilt with an `<img>` created **in the inner document** plus an `onload` callback
  that draws it. Event listeners on nodes of a document whose scripting is disabled are not a dependable mechanism
  (they are one of the reasons rrweb ties canvas replay to `allow-scripts`), and the URL is loaded unvalidated.

## 3. What we do instead (player, `src/canvas.ts`)

The inner iframe is `allow-same-origin` without scripts, so the player script (parent realm) can reach its DOM:
`replayer.getMirror().getNode(id)` returns the real `<canvas>` element. Calling `getContext('2d')`, `clearRect` and
`drawImage` on it are plain method calls from the player realm: no script runs in the inner document, no listener is
attached to its nodes, the sandbox stays `allow-same-origin` only and `UNSAFE_replayCanvas` stays `false`.

`CanvasPainter`:

1. **Input**: `rr_dataURL` attributes are removed from snapshot / added canvas nodes by `sanitizeEvents` (rrweb never
   sees them) and handed to the painter; `CanvasMutation` events are read from the replayer's `event-cast` stream
   (rrweb itself ignores them).
2. **Strict validation**, everything else is dropped:
   - data URLs: exactly `data:image/(webp|png|jpeg);base64,<base64>` (no parameters, no `svg+xml`, no `text/html`, no
     `javascript:`);
   - frames: exactly the two-command shape above (`clearRect` + `drawImage` of `ImageBitmap(Blob(ArrayBuffer))`), MIME
     in the same allow-list. Arbitrary `property` names and `rr_type` values are never interpreted;
   - base64 alphabet only, size capped (4 MB decoded), and the decoded bytes must start with the format's magic number
     (`RIFF....WEBP`, `\x89PNG\r\n\x1a\n`, `\xFF\xD8\xFF`): a mislabelled SVG/HTML payload is refused.
3. **Decoding** in the player realm: `createImageBitmap(new Blob([bytes], { type }))`. Raster decoders only: no SVG,
   no document, nothing that can run script.
4. **Drawing**: `clearRect` + `drawImage(bitmap, 0, 0)` on the canvas resolved by id at draw time (after rrweb has
   flushed its virtual DOM). Seeking re-casts hundreds of frames synchronously: the painter coalesces them and keeps
   only the most recent one per canvas. At most one decode is in flight per canvas; frames arriving meanwhile replace
   the queued one, and each decoded frame is painted before the next decode starts, so a canvas keeps updating even
   when decoding is slower than the frame rate. A decode begun before a reset (rebuilt DOM after a seek) is dropped.

**Limitation (WebGL)**: checkpoint restoration is guaranteed for 2D canvases only. A WebGL canvas has no `rr_dataURL`
in full snapshots, and the worker drops identical consecutive frames: when its last change happened before the
checkpoint a seek starts from, a static WebGL canvas stays blank until its next change. Playing from the start is
not affected (the frames are applied in order).

Result: canvas replay works in the DOM engine with the same sandbox as before. The `xss.test.ts` and `canvas.test.ts`
suites check the refusals (non-image data URLs, `javascript:`, `image/svg+xml`, wrong magic bytes, unknown commands)
and that the inner iframe never gets `allow-scripts`.

## 4. SDK option `replay.canvas` (off by default)

Project setting, like `mask`: `settings.replay.canvas = true` (dashboard: Settings > Project > Replay).
When on, `record()` gets `recordCanvas: true`, `sampling.canvas = 2` (fps) and
`dataURLOptions: { type: 'image/webp', quality: 0.4 }`. `[data-pt-block]` and the project block selector also block
canvases (rrweb applies `blockSelector` to the canvas observer).

Throughput: a full-screen animated canvas at 2 fps and WebP q=0.4 is roughly 20-60 KB per frame, i.e. 40-120 KB/s
of raw JSON (base64). Measured bundle impact: `replay.js` +0.3 KB gzip (56.65 to 56.96 KB) (the worker was already bundled), core unchanged. Static canvases cost nothing after the first frame (deduplicated in the worker). The existing
1 MB raw chunk cap applies, so a busy canvas produces more, smaller chunks; replay quota is unchanged. This is why the
option stays off by default and should only be enabled on projects whose canvases matter (charts, maps, editors).

## 5. Iframes

- **Same-origin iframes** are already recorded by rrweb (no option) and replayed as nested iframes inside the inner
  replay iframe. Sandbox flags are inherited by nested browsing contexts, so they are scriptless too.
  `sanitizeEvents` strips `srcdoc`, `on*` and `javascript:` URLs from them like from any node.
- **Cross-origin iframes**: project settings `replay.cross_origin_iframes = true` and `replay.iframe_parent_origins`
  set `recordCrossOriginIframes: true`.
  The SDK **must also be loaded in the child page** (same project key, replay enabled and consented there): rrweb in
  the child then sends its events to `window.parent` and the parent's recorder merges them. In the player they are
  ordinary mutations under the iframe node: no change, no extra sandbox flag.
  - rrweb posts the child's events to the parent with `targetOrigin '*'`: any page framing the child would receive its
  (masked) replay events. The SDK therefore only hands events to the parent when the parent's origin
  (`location.ancestorOrigins[0]`, else the `document.referrer` origin) is listed in `replay.iframe_parent_origins`;
  otherwise the framed page records its own session. The child page should also send a restrictive `frame-ancestors`.
  - The parent only accepts rrweb messages coming from an iframe element it has registered, whose origin matches the
  claimed origin (rrweb's `handleMessage`).
