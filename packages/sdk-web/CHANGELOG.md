# Changelog

## 0.7.0 - 2026-12-06

- `utm_*`: once the visitor has accepted measurement (full mode), the parameters of the landing page are kept in `sessionStorage` (`pt_utm`) for the tab, so the next full page loads of a multi-page site still carry the campaign. The set expires after 30 minutes without a pageview and is removed when consent is withdrawn. Without consent nothing is written and the parameters live in memory, on the landing page only.
- A page whose URL carries `utm_*` now replaces the previous set instead of merging into it (an old `utm_term` no longer sticks to a new campaign). A page without `utm_*` keeps the current set.

## 0.6.0 - 2026-12-01

Fixes from a review of the SDK. Two changes are visible outside it.

- Recorded URLs: the query parameters `q` and `search` are now removed, like `jwt`, `bearer`, `refresh`, `client_secret` and `phone` (internal search terms and phone numbers are personal data). A site that read `q` or `search` from the URLs of `$pageview`, `$network`, replay or the referrer will no longer find them.
- `identify()` with an empty or invalid id is ignored (it used to send events with an empty `distinct_id`); a finite number is turned into a string. Identifying another user no longer keeps the traits of the previous one.

Never throw into the site:

- `track()` / `identify()` with a property that cannot be serialised (circular reference, BigInt, a `toJSON` that throws) drops that event. It used to stay at the head of the queue and block every later batch, and the page-hide send threw before `sendBeacon`. Events are copied when captured, so a later change to the object does not alter them.
- Every public function is wrapped. `init()` checks its arguments first (a missing or empty `host`, or an empty key: nothing is installed; a relative host such as `/st` is still a host), and the `<script>` tag without `data-host` and `src` stays inert.
- The patches on `history`, `fetch`, `XMLHttpRequest` and `console`, the `unhandledrejection` listener and flag subscribers can no longer throw into the site's own calls. If gzip fails, the body is sent as plain text.
- Corrupted storage is ignored: `pt_consent` without choices, `null` entries in `pt_q`, `pt_u`, `pt_s`, `pt_cfg` or `pt_flags` of the wrong shape, flag definitions that are not an array.

Consent:

- `optOut()` before the config is loaded is written at once: a reload before the config arrives found the old `analytics: true` and tracking resumed. `optOut()` called before `init()` is still applied when the SDK starts.
- Several tabs: a choice made in one tab (a withdrawal above all) is followed by the others through the `storage` event. A refusing tab no longer sees another tab recreate `pt_id`, `pt_s` or `pt_q`. `pt_q` is merged by event id instead of being overwritten.
- A batch or a replay chunk being retried stops as soon as consent is withdrawn. Replay starts, and keeps running, only in full measurement (analytics granted): `optIn(['replay'])` alone no longer records.
- Withdrawing personalization alone removes the user id, the traits and `$identify` from the events already queued, from `pt_q` (including what another tab left there) and from a queue adopted at load.
- An expired or outdated choice clears `pt_id`, `pt_s`, `pt_q` and `pt_u`, and the identity already loaded in memory.
- Events buffered before the choice take the session id that is adopted. Events kept from a previous page are sent without waiting for a new event.
- In full measurement, a page hide no longer sends events or replay chunks ahead of a consent proof the server has not acknowledged; they stay queued for the next page. The exempt measurement, which saves nothing, is sent as before. A permanent 4xx on the proof ends it (it was re-sent on every page load).
- Scripts released by consent keep their CSP nonce and their order. A throwing `onChoice` no longer leaves the banner on screen. A protocol-relative `logo_url` (`//host/…`) is refused. A banner without text for the language reports itself closed. A banner that fails to build keeps the "manage" button.

Network:

- The config fetch is retried (30 s, doubling up to 5 min, and at once on `online`) instead of leaving the page waiting for consent for good. Every sleeping retry wakes up on `online`, not only the last one. `Retry-After` is capped at 5 minutes. Flags that need the server are asked as soon as the config is there. Overlapping flag reloads apply only the latest answer.

Capture:

- The quotas "per page load" (20 errors, 100 console messages, 200 requests, 500 clicks) refill (1 per 30 s, 10 s, 5 s and 2 s): a single-page app left open keeps capturing.
- A click on an anchor to `#` is no longer a dead click.
- Replay URL triggers no longer build a regular expression from the pattern: `*a*a*a*b` could freeze the page. Patterns longer than 200 characters never match.
- Replay: a chunk dropped because the queue is full no longer uses up a sequence number (the player stopped at that hole), and a full snapshot follows once there is room again. `mailto:`, `tel:` and `sms:` links are recorded as `mailto:*`, `tel:*`, `sms:*`; attribute values that are an e-mail address or hold a JWT are masked. E-mail addresses, Bearer tokens and JWTs are masked in the text of `$error` and `$console`.
- Size: the core is now 11.05 KB gzip. The budget (NFR-06) goes from 10 KB to 11.5 KB gzip, and `pnpm size` checks it.

## 0.5.1 - 2026-11-25

- Consent: the exempt measurement stays anonymous. A choice that grants `personalization` without `analytics` (for example `optIn(['personalization'])`) no longer lets `identify()` attach a user id to it: the call waits until analytics is accepted too.
- Consent: a refusal stored before the banner was switched off, or by a visitor outside its regions, stays a refusal and does not start the exempt measurement.

## 0.5.0 - 2026-11-25

- Consent: with `exempt_analytics` on and a banner shown, the anonymous in-memory measurement is no longer stopped when the visitor refuses. It needs no consent, so it goes on with the same in-memory id and session, and nothing is written to the browser. Replay, `identify` and every persistent write still need consent. A GPC or Do Not Track signal now stops it, before the choice as well as after a refusal (until now, exempt mode ignored GPC while the banner was shown). A project without a banner, or a visitor outside its regions, is unchanged. Withdrawing a choice that had been persistent still forgets the old id and queue.

## 0.4.0 - 2026-11-24

Three changes affect more than the SDK itself.

- Feature flags: `semver_gte` and `semver_lt` now ignore a leading `v` (`v2.1.0` = `2.1.0`) and build metadata (`+b1`), and a pre-release sorts below its final version (`1.4.0-rc1` < `1.4.0`). The server applies this rule already. Every SDK published before this one (this SDK up to 0.3.0, and the other platforms until they are updated) still reads `v2.1.0` as major version 0 and treats `1.4.0-rc1` as equal to `1.4.0`. Until all of them are updated, the same flag can give two different results for the same visitor, depending on where it is evaluated.
- Heatmaps: `$scroll_depth` can be sent a second time for the same page view, with `resumed: true`, when a reader leaves the tab and then reads further down. The server counts each `$scroll_depth` event as a view, so heatmap totals are inflated until the server ignores events that carry `resumed`.
- Error grouping: the `$error` fingerprint changed (see below). After the deployment that ships this version, each web error opens one new issue. The old issue keeps its history and stops receiving occurrences. Existing rows are not rewritten.

Other changes:

- Replay: the chunk number is saved in `localStorage` (`pt_s`) with every chunk and read again before the next one. A reload or a second tab of the same session no longer reuses numbers the server already holds (it answered them as duplicates and those chunks were lost). Each write of `pt_s` keeps the higher of the stored and the in-memory number, so a tab that only saves its event queue cannot move the counter back.
- Replay: chunks that could not be sent (offline, network error, 429, 5xx) stay queued, up to 20, and are retried in order, oldest first, so the sequence has no hole that stops the player. A refusal that will not change (400, 413...) drops the chunk. When the queue is full, the newest chunk is dropped, never the one being retried. A 403 (consent refused by the server) still stops the recorder.
- Signed URLs: the `X-Amz-*` and `X-Goog-*` parameters (S3, GCS) are removed from the URLs of events and from every URL in the replay (`src`, `href`, each `srcset` candidate, the page URL). In the text of `$error` and `$console`, relative and scheme-less signed URLs are masked too. The replay also cleans `data-src` and each candidate of `data-srcset`; the second candidate of a `data-srcset` used to keep its token.
- `$console` messages go through the same cleaning as `$error` (credentials, sensitive parameters, signed URLs). The message, stack and error type are cut to 500, 4000 and 100 characters before any processing, so a 100 KB message can no longer freeze the page.
- `$error` fingerprint: before hashing, minified function names, hashed file names (`index-Dk9HfQzL.js`), line and column numbers, other numbers and URL origins and queries are removed, and the first three stack frames count, for Chrome, Firefox and Safari alike. Known limits: a function name of three characters or fewer is treated as minified, and a Safari frame whose name contains a space (`global code@...`) is skipped.
- Several tabs: a tab whose session expired joins the session another tab kept alive instead of opening its own, and the tabs of one session share the replay chunk counter.
- A consent proof whose upload throws (for example when gzip fails) no longer blocks the events and replay chunks queued behind it. It stays pending for the next page load.
- A direct visit (empty `document.referrer`) now gives an empty `referrer` instead of the current page. An unhandled rejection whose reason has no string message no longer throws inside the SDK.
- Consent banner: the text colour (black or white) is picked on contrast with a threshold of about 0.18 instead of 0.4, and short hex colours (`#fc0`) and colour names (`yellow`) are understood.
- `$scroll_depth` is sent as soon as the tab goes to the background, because a mobile browser can kill it without firing `pagehide`.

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
