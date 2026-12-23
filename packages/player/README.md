# @sheeptrack/player

Sandboxed replay player (SEC-07, FR-RPW-05/06/10/14, FR-RPF-06, FR-RPK-08). Static bundle: `pnpm build` gives `dist/index.html` + `player.js` + `player.css` (about 65 KB gzip JS, rrweb included). `pnpm test` runs vitest.

## Embedding (dashboard)

```html
<iframe src="/player/index.html" sandbox="allow-scripts" allow="fullscreen"></iframe>
<!-- with PLAYER_ORIGIN (another origin): -->
<iframe src="https://player.example/player/index.html" sandbox="allow-scripts allow-same-origin" allow="fullscreen"></iframe>
```

Known limit: in an opaque-origin frame, Chrome makes rrweb's inner iframe cross-origin (sandbox flags are inherited), so rrweb cannot reach its `contentDocument` and the replay stays blank (checked with `e2e/sandbox.mjs`; rrweb uses `contentDocument` ~27 times, not patchable). The safe way to render is to serve the player from a **distinct origin** (`PLAYER_ORIGIN`, see `docs/install.md`) and add `allow-same-origin` only there: the player then cannot read the dashboard cookies or DOM. `allow-same-origin` + `allow-scripts` on the dashboard origin is forbidden. `node e2e/sandbox.mjs` (Playwright, see header) proves both cases in real Chrome.

- **No `allow-same-origin` on the dashboard origin**: opaque origin, no access to the dashboard cookies. The parent fetches chunks (with its auth cookie) and forwards them by `postMessage`.
- The server serves `/player/` with `Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' http: https:; img-src * data: blob:; font-src * data:; base-uri 'none'; form-action 'none'; frame-src 'self'` (same policy also in a `<meta>`). External stylesheets are allowed like images and fonts: a sheet rrweb could not inline (cross-origin without readable rules, slow load) is loaded from the recorded site, without its `crossorigin`/`integrity` attributes, which the player's origin cannot satisfy.
- The script is a classic `defer` script, not a module: module scripts in an opaque origin would need CORS headers.
- rrweb rebuilds the DOM in an inner iframe with `sandbox="allow-same-origin"` (never `allow-scripts`). Recorded data is also stripped of `on*` attributes, `javascript:` URLs and `srcdoc` before replay (`src/sanitize.ts`). rrweb's canvas replay (`UNSAFE_replayCanvas`) stays disabled: it needs `allow-scripts`. Canvas frames are painted by `src/canvas.ts` instead (validated WebP/PNG/JPEG only, drawn from the player realm), see `docs/replay-canvas.md`.
- Only messages whose `source` is the parent window are accepted, and each is validated (`parseParentMessage`).
- Pinned: `@rrweb/replay` and `rrweb` `2.0.0-alpha.20` (must match the recorder in `@sheeptrack/web`).

## Protocol (types in `src/messages.ts`: `import type { ParentMessage } from '@sheeptrack/player/messages'`)

All times are **ms since `first_ts` of chunk 0** (the replay origin).

Parent to player:

| type | payload | notes |
|---|---|---|
| `load` | `v?` (version of this message contract the dashboard speaks, `1` today; a greater one than the player's gets an `error` back and a best-effort load), `mode: 'dom'\|'frames'`, `meta: {totalChunks, durationMs?, chunks?: {seq, first_ts, last_ts, checkpoint?}[], live?}` | resets the player. `live: true` (needs `chunks`): the visit is still going on, see below. `dom` = `DomChunk`, `frames` = `FramesChunk` (`@sheeptrack/protocol`) |
| `chunk` | `seq`, `data` | any order; replayed in seq order, duplicates ignored |
| `chunks` | `items: {seq, first_ts, last_ts, checkpoint?}[]` | live visit: entries added at the end of the index. `seq` is the position, the first new one follows the last known; known entries are ignored, and a message with a hole is ignored as a whole |
| `live` | `value` | `false`: the visit ended, it is a plain replay from there, at the same position. `true`: the visitor came back; a viewer who stayed at the end follows again |
| `seek` | `ms` | past the loaded data: applied once the chunks arrive (`needChunk`) |
| `play`, `pause` | | |
| `speed` | `value: 0.5\|1\|2\|4\|8` | |
| `skipInactive` | `value: boolean` | |
| `theme` | `value: 'light'\|'dark'` | default follows `prefers-color-scheme` |
| `reducedMotion` | `value: boolean` | `prefers-reduced-motion` is honoured too |
| `lang` | `value: 'fr'\|'en'` | language of the player's own texts; default: the browser's |
| `markers` | `items: {t, kind, label?}[]` | `kind`: `click, error, network, custom, rage, dead, errorclick`. Added to the markers derived from chunks (clicks, `$rageclick`/`$deadclick`/`$errorclick`/`$error`/failed `$network` custom events, touches, errors) |
| `segments` | `items: {start, end, label, url?}[]` | pages of the visit on the progress bar, replacing the ones sent before. `url` (http/https): the address shown above the replay during the segment, instead of the one in the recording, which only names the page it started on (a single-page app changes page without a new recording) |
| `network` | `items: {t, method, url, status, durationMs?}[]` | network panel; status >= 400 or 0 also adds a marker |
| `console` | `items: {t, level, text}[]` | console panel, text only |
| `view` | `value: 'player'\|'page'` | `page` (heatmaps): the whole recorded document (full scroll height and width, read from rrweb's iframe) scaled to the frame width, top-left aligned, no controls or replay cursor; the player answers with `pageSize`. Send it before `load`. Fixed elements show at their top-of-page place. In an opaque-origin frame the document cannot be read and the recorded viewport size is used. |

Player to parent (`targetOrigin` is `*`: an opaque origin cannot know the parent origin; payloads hold no secret):

| type | payload |
|---|---|
| `ready` | `version: 1`; send `load` after it |
| `error` | `code: 'unsupported_version'`, `message`: `load.v` is newer than the player's `PROTOCOL_VERSION` (also logged with `console.warn`; the load still goes ahead) |
| `progress` | `loaded`, `total` (chunks delivered in order / `totalChunks`) |
| `time` | `current`, `total`, `playing` (about every 250 ms) |
| `markerClick` | `marker` |
| `needChunk` | `seq`: first undelivered chunk; sent after `load` (0), when playback stalls, or on a seek past the loaded data. Answer with `chunk`. |
| `live` | `following`, `idleMs`: live visit, when it changes. `following` is false while paused or at an earlier moment; `idleMs` is how long the recording has shown no gesture |
| `labels` | `items: {t, text}[]`: text of the clicked elements in the chunks loaded so far, plain and at most 80 characters. `text` is `''` for a click on something without a text |
| `pageSize` | `width`, `height` in CSS px. `player` view: size of the recorded window when the recording starts, sent once per `load`, so the parent can give the frame the same proportions (the controls take 86 px more in height). `page` view: size of the recorded document. The player measures again every 250 ms for about 5 s after the first chunk, a seek or a switch to `page` view, and sends `pageSize` again when the size changes within that window (images, fonts); a change after it is not reported. The parent gives the frame these proportions. |

Frames mode (Android/Flutter): `touch` events need `data.x`, `data.y` in the frame pixel space (`w` x `h`), optional `data.action` (`down`/`tap` add a click marker). Frame `mime` must be `image/webp` or `image/jpeg` and `data` strict base64, otherwise the frame is dropped.

## UI

Play/pause, scrubber (pointer capture, 1:1 tracking, buffered bar, markers fading in over 150 ms), speed 0.5x to 8x, skip inactivity, network/console panel, fullscreen (needs `allow="fullscreen"` on the iframe). Keyboard: `Space` play/pause, left/right arrows +-5 s, `[` `]` speed, `f` fullscreen, `l` back to live. Determinate progress ring (chunks loaded / total), never a full-screen spinner. UI text in fr/en, from the `lang` message or `navigator.language`.

## Live visits

With `live: true` the player starts at the last chunk (from the nearest checkpoint, so a long visit is not downloaded from its start) and plays at 1x. The parent sends the new index entries as they appear; the player asks for them with `needChunk` as usual. While the viewer follows, playback never stays more than 3 s behind the start of the latest chunk: it jumps ahead instead of adding up delays. Pausing or seeking stops following; the live button, `l`, or playing up to the end follows again.
