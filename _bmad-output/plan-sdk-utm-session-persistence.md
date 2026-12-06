---
title: 'Web SDK: keep utm_* across page loads'
type: feature
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: 'cdbc0e614e7e4d3f77fc066f439479e5b55704dc'
route: oneshot
route_source: auto
risk: low
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The web SDK keeps `utm_*` in a JS variable only. On a multi-page site, the first full page load carries the campaign, the next one does not, so later pageviews and events are attributed to the site itself or to `(direct)`.

**Approach:** In full consent mode, keep the last `utm_*` seen in `sessionStorage` (`pt_utm`, with a timestamp) and reload it at init. A page whose URL carries `utm_*` replaces the stored set. Outside full mode nothing is written.

## Boundaries & Constraints

**Always:** Writes only when `mode() === 'full'`. Withdrawal of consent clears `pt_utm`. Storage that is blocked, full or corrupted never throws and is ignored. Each value is cut to 200 characters; only keys starting with `utm_` with string values are kept. A stored set older than the session length (30 min since last pageview) is ignored.

**Never:** No cookie, no `localStorage` for this. No change to the server or to the dashboard. No new public API.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| UTM-1 | Second page load | `pt_utm` stored, URL without utm | events carry the stored utm_* | No error expected |
| UTM-2 | New campaign | stored utm_source=a, URL has utm_source=b only | events carry utm_source=b and nothing else from the old set | No error expected |
| UTM-3 | Not in full mode | consent refused or exempt (mem) | nothing written to sessionStorage | No error expected |
| UTM-4 | Withdrawal | `optOut()` after storing | `pt_utm` removed | No error expected |
| UTM-5 | Bad storage | invalid JSON, wrong shape, non-string values, sessionStorage throws | ignored, SDK keeps working | Never throws |
| UTM-6 | Stale set | stored more than 30 min ago | ignored | No error expected |
| UTM-7 | Long value | utm value over 200 chars | cut to 200 | No error expected |

</frozen-after-approval>

## Implementation Notes

Oneshot: about 30 lines in one file plus tests, a changelog entry and a help sentence. A URL carrying utm_* now replaces the set instead of merging into it, so an old `utm_term` cannot stick to a new campaign.

Files: `packages/sdk-web/src/index.ts`, `packages/sdk-web/test/utm.test.ts`, `packages/sdk-web/CHANGELOG.md`, `SIZES.md` (regenerated), help pages `parcours.ts` (en, fr). Reading the stored set only happens in full mode (init with cached config, or `adopt()`), so a first page load before consent sends its pageview without the stored campaign. Not changed on purpose: `reset()` keeps the campaign (same visit, only the identity changes).

## Review Triage Log

- Dashboard touched (frozen "no dashboard change"): false. The user asked for help text; the Never line meant no functional change.
- `loadUtm` ignored consent: real (medium). Fixed: full mode only, removed in other modes, test added.
- In-memory `utm` survived withdrawal and came back on opt-in: real (medium). Fixed in `wipe()`, test added.
- Expiry only checked at load, SPA pageview revived a stale set: real (low). Fixed with `utmAt`, test added.
- Future timestamp never expires: real (low). Fixed, test added.
- No cap on number of keys: real (low). Fixed (10), test added.
- Empty `utm_*` value erased the set: real (low). Fixed, test added.
- Test helper could pass vacuously (old SDK still patched): real (medium). Fixed with `restoreHistory()`; a mutation (loader returning `{}`) now fails 4 tests.
- `reset()` keeps the campaign: false, by design (see notes).
- `pageviews: false` never reads the URL: pre-existing, not caused by this change.

## Verification

**Commands:**
- `cd packages/sdk-web && npx vitest run` -- expected: all pass
- `cd packages/sdk-web && npx tsc --noEmit -p tsconfig.json` -- expected: no error
