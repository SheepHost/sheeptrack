# Changelog

## 0.3.0

- Replay: a full snapshot at most every 2 minutes, so the player can seek from the nearest one instead of replaying the session from its start. The delay is checked on each recorded change, so an idle page gets its checkpoint with its next change.
- Replay: chunks are gzipped once when cut, and the page-hide beacon reuses the compressed body when it is ready (plain JSON otherwise); the browser may still refuse a large beacon, which then stays queued. The chunk cut follows the measured size on the wire (1 MB target, not a beacon limit) instead of a fixed raw size.
- Replay: canvas content recorded as WebP frames (2 per second) when the project setting `replay.canvas` is on; if the site's CSP blocks rrweb's worker (whether rrweb swallows the error or throws it), recording restarts without canvas instead of stopping.
- Replay: cross-origin iframes that also load the SDK are merged into the parent's replay when `replay.cross_origin_iframes` is on; a framed page only hands its events to the origins listed in `replay.iframe_parent_origins`, once `location.ancestorOrigins` confirms the parent (without it, e.g. in Firefox, the frame records its own replay), and scrubs them as it does its own uploads. Events from a paused or replaced recorder are ignored. Known limit: after a far seek, the player starts from the parent's last full snapshot, so a merged iframe stays blank until its own next full snapshot (2 minutes at most).
- Console: when `console` is not passed to `init`, the levels come from the project settings (remote config), still warn+error by default; nothing is captured until that config has loaded.
- Network: `$network` events carry the response `size` (Content-Length, 0 included) when the server exposes it; a reused `XMLHttpRequest` reports each response once, for its own URL.
- Heatmaps: clicks inside a `position: fixed` element (sticky header, chat button) are recorded with viewport coordinates, so they land on the element at the top of the page instead of wherever the visitor had scrolled; a fixed element inside a transformed container scrolls with the page and keeps document coordinates.
- Heatmaps: on back / forward navigation (`popstate`), the scroll depth of the page left is no longer attributed to the page shown next; on `pushState` / `replaceState` the page left is measured before the route changes, so a scroll just before the navigation counts.
- Replay fixes: if gzip fails the chunk is sent as plain JSON and the upload queue never stays blocked; a chunk still waiting for gzip at page hide goes out by beacon.

## 0.2.1

- Replay: URLs are recorded absolute (same-origin images were stored as paths and did not load in the player) and each `srcset` candidate is cleaned on its own instead of the whole list being mangled.

## 0.2.0

- Consent: `consent.get()` (choice per category, `null` before any choice) and `consent.onChange(cb)`, plus a `pt:consent` event on `window`, so tools loaded from npm or in JS follow the SheepTrack choice.
- Consent banner: floating "Manage my cookies" button once a choice exists; `data-pt-consent-open` on any element reopens the preferences and hides that button.
- Consent banner takes the page font, colours and first button; `--pt-primary`, `--pt-primary-text`, `--pt-bg`, `--pt-text`, `--pt-border`, `--pt-font`, `--pt-radius` on `:root` (dashboard colours win).
- Fixes: consent proof survives navigation and offline, replay waits for it; refused replay chunks kept, contenteditable text masked; `regions: 'eu'` covers EU/EEA time zones outside `Europe/*`; in-memory queue capped, replay paused in a hidden tab; `pt_flags` cache read, no client-side UA parsing.

## 0.1.0

- First npm release.
