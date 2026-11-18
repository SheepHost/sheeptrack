# Changelog

## 0.3.0

- Replay: a full snapshot every 2 minutes, so the player can seek from the nearest one instead of replaying the session from its start.
- Replay: chunks are gzipped once when cut, so the page-hide beacon also sends the compressed body; the chunk cut follows the measured size on the wire (1 MB) instead of a fixed raw size.
- Replay: canvas content recorded as WebP frames (2 per second) when the project setting `replay.canvas` is on; if the site's CSP blocks rrweb's worker, recording restarts without canvas instead of stopping.
- Replay: cross-origin iframes that also load the SDK are merged into the parent's replay when `replay.cross_origin_iframes` is on; a framed page only hands its events to the origins listed in `replay.iframe_parent_origins`.
- Console: when `console` is not passed to `init`, the levels come from the project settings (remote config), still warn+error by default.
- Network: `$network` events carry the response `size` (Content-Length) when the server exposes it.
- Heatmaps: clicks inside a `position: fixed` element (sticky header, chat button) are recorded with viewport coordinates, so they land on the element at the top of the page instead of wherever the visitor had scrolled.
- Heatmaps: on back / forward navigation (`popstate`), the scroll depth of the page left is no longer attributed to the page shown next.

## 0.2.1

- Replay: URLs are recorded absolute (same-origin images were stored as paths and did not load in the player) and each `srcset` candidate is cleaned on its own instead of the whole list being mangled.

## 0.2.0

- Consent: `consent.get()` (choice per category, `null` before any choice) and `consent.onChange(cb)`, plus a `pt:consent` event on `window`, so tools loaded from npm or in JS follow the SheepTrack choice.
- Consent banner: floating "Manage my cookies" button once a choice exists; `data-pt-consent-open` on any element reopens the preferences and hides that button.
- Consent banner takes the page font, colours and first button; `--pt-primary`, `--pt-primary-text`, `--pt-bg`, `--pt-text`, `--pt-border`, `--pt-font`, `--pt-radius` on `:root` (dashboard colours win).
- Fixes: consent proof survives navigation and offline, replay waits for it; refused replay chunks kept, contenteditable text masked; `regions: 'eu'` covers EU/EEA time zones outside `Europe/*`; in-memory queue capped, replay paused in a hidden tab; `pt_flags` cache read, no client-side UA parsing.

## 0.1.0

- First npm release.
