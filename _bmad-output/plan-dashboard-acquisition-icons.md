---
title: 'Dashboard: icons for traffic sources and a campaigns table'
type: feature
ticket: ''
created: '2026-12-06'
status: built
baseline_revision: '3feebac8'
route: full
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

**Problem:** The Overview "Top sources" table is plain text and the campaigns the server already returns (`web.campaigns`, from `utm_campaign`) are never shown. It is hard to see at a glance where visitors come from and which campaign brought them. The Attribution view (first/last touch per source, medium, campaign) is also text only.

**Approach:** A small `st-source-icon` component maps a source label (utm_source or referrer host such as `google.com`, `reddit.com`, `t.co`, `(direct)`, `newsletter`) to an icon and a tint. Use it in the Overview sources table and in the Attribution table, and add a "Top campaigns" card to the Overview next to the sources. The success signal: a visitor from `utm_source=reddit&utm_campaign=launch` shows a Reddit-style icon in Sources and a `launch` row in Campaigns.

## Boundaries & Constraints

**Always:** Icons are decorative (the label text stays next to them, so nothing relies on colour or shape). Colours come from CSS variables with a neutral fallback, readable in light and dark. Labels are compared lowercase, `www.` and subdomain prefixes ignored (`l.facebook.com`, `m.facebook.com` → Facebook). Unknown source → generic globe; `(direct)` → direct icon; campaign rows use a megaphone icon. CSV export keeps the plain label only.

**Never:** No server, SQL, schema or SDK change (the data is already there). No new dependency, no remote favicon fetching (privacy and CSP). No change to the filters or to the attribution maths.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| SRC-1 | Known network | `reddit.com`, `l.facebook.com`, `t.co`, `LinkedIn` | Matching network icon, case and `www.`/subdomain ignored | No error expected |
| SRC-2 | Search / mail / direct | `google.com`, `bing.com`, `newsletter`, `(direct)` | Search, mail and direct icons | No error expected |
| SRC-3 | Unknown or empty | `my-blog.fr`, `''`, `(none)` | Globe (or direct for `(none)`) icon, label unchanged | Never throws |
| SRC-4 | Look-alike host | `notreddit.com`, `reddit.com.evil.fr` | Globe, not Reddit | No error expected |
| CMP-1 | No campaign data | `web.campaigns` empty | Campaigns card shows the empty state, sources card unaffected | No error expected |

</frozen-after-approval>

## Code Map

- `apps/dashboard/src/app/ui/icon.ts` -- existing lucide wrapper (`st-icon`), reuse; `ui/index.ts` exports the kit.
- `apps/dashboard/src/app/ui/table.ts` -- custom cell via `<ng-template stCell let-row let-col="col">`; `Column.value` feeds CSV, so a template cell keeps the export plain.
- `apps/dashboard/src/app/features/overview/overview.page.ts` -- `tops` computed builds the cards (pages, sources, countries, device); `web.campaigns` is in `WebResult` (`core/api-observe.ts`) but unused.
- `apps/dashboard/src/app/features/paths/attribution.view.ts` -- label column to decorate.
- `apps/dashboard/src/app/i18n/{fr,en}.json` -- `overview.sources`, `overview.source` exist; add `overview.campaigns`, `overview.campaign`, `source.direct`.
- lucide 1.x has Facebook, Instagram, Linkedin, Youtube, Twitter, Twitch, Github, Search, Mail, Newspaper, Globe, Megaphone, Link, MessageCircle; no Reddit, TikTok or Google icon, so those use the closest generic one (message-circle for Reddit, play for TikTok, search for Google).

## Tasks & Acceptance

**Execution:**
- [ ] `apps/dashboard/src/app/ui/source-icon.logic.ts` -- pure `sourceKind(label)` → `{ key, icon, tone }`, exact host/word match with a `www.`/subdomain strip -- testable without Angular
- [ ] `apps/dashboard/src/app/ui/source-icon.logic.spec.ts` -- cover SRC-1..4 (case, subdomain, look-alike, empty)
- [ ] `apps/dashboard/src/app/ui/source-icon.ts` -- `st-source-icon` (icon in a tinted round chip + label text), export from `ui/index.ts`
- [ ] `apps/dashboard/src/app/features/overview/overview.page.ts` -- stCell for sources and campaigns cards, new campaigns card, loop over `tops` keeps working
- [ ] `apps/dashboard/src/app/features/paths/attribution.view.ts` -- icon in the label column for source dimensions
- [ ] `apps/dashboard/src/app/i18n/fr.json`, `en.json` -- new keys, both languages
- [ ] Browser check on the dev server with seeded UTM data (light and dark, narrow width)

**Acceptance Criteria:**
- SRC-1: WHEN a source is a known network host or name, the table shall show that network's icon next to the unchanged label.
- SRC-4: WHEN a host only contains a network name inside another domain, the table shall show the generic globe.
- CMP-1: WHEN the period has campaign data, the Overview shall list campaigns ranked by pageviews with visitors; WHEN it has none, the card shall show an empty state.
- WHEN a table is exported to CSV, the system shall export the plain label without icon text.

## Implementation Notes

## Verification

**Commands:**
- `pnpm --filter @sheeptrack/dashboard test` -- expected: all green, new spec included
- `pnpm --filter @sheeptrack/dashboard build` -- expected: success, no type error

**Manual checks (if no CLI):**
- Overview in the browser with seeded data: sources have icons, campaigns card present, dark mode and 375px width readable, console clean.
