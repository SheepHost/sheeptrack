# Analytics performance (NFR-05)

Target: p95 < 2 s at the reference volume (2.94 M events over 30 days, 1 project), PostgreSQL only (gate G2, no ClickHouse).
Measurement: `cd apps/server && node --env-file=.env scripts/seed-volume.mjs --keep --runs 10` (loads ~2.95 M events, ~6 min), then
`--reuse --keep [--only <text>]` to replay without reloading; `DIST=../dist-base` measures another compiled version (before/after comparison).
Measurement machine: 12 cores, 15 GB, PostgreSQL 17 in Docker, shared with other workloads (load average 2 to 17): the figures are orders of magnitude, ±20%.

## Results (p50 / p95 in ms)

| Analysis | Before (default settings) | After, default settings | After, recommended settings (docs/ops.md) |
|---|---|---|---|
| Trend, 1 series + breakdown | 2517 / 2806 | 892 / 980 | 820 / 898 |
| Trend, 3 series | 3521 / 3585 | 1255 / 1383 | 638 / 672 |
| Trend, 3 series + comparison | 3545 / 3609 | 1403 / 1847 | 662 / 734 |
| Trend, total, by hour | 1652 / 1674 | 540 / 659 | 508 / 586 |
| Strict funnel, 4 steps | 1476 / 1493 | 665 / 707 | 636 / 702 |
| Loose funnel + breakdown | 3054 / 3109 | 1005 / 1106 | 1004 / 1130 |
| Day retention | 2828 / 2961 | 961 / 1014 | 1043 / 1315 |
| Week retention | 3307 / 3573 | 1072 / 1199 | 1064 / 1308 |
| Paths | 9520 / 9553 | 1483 / 1550 | 1091 / 1253 |
| Lifecycle | 7823 / 7873 | 907 / 1175 | 1048 / 1210 |
| Stickiness | 2638 / 2671 | 782 / 1056 | 882 / 996 |
| Web analytics | 14565 / 14609 | 2458 / 2983 | 2482 / 3650 |

### Revenue (December 2026)

Measured apart, on a project of 1.19 M events over 30 days with 5,847 purchases (p50 / p95 in ms, loaded machine):

| Query | Time |
|---|---|
| Revenue by source and campaign | 513 / 549 (2547 / 2671 with 71,000 purchases) |
| Strict funnel + breakdown + revenue | 1139 / 1404 (1238 / 1386 without revenue) |
| Loose funnel + revenue | 1241 / 1719 |
| Attribution of purchases + revenue | 1352 / 1518 (1428 / 1612 before, without revenue) |
| Attribution of 24,000 conversions + revenue | 5090 / 6501 (3586 / 3817 before, without revenue) |
| Preview of a setting, suggestions | 32 / 39, 48 / 50 |

Purchases are read through the `(project_id, name, ts)` index, for the period only. The touches of a buyer are found with index walks of one row
(`LIMIT 1`, one per raw id) instead of a join over every page view. The overview asks for revenue in its own request, so its other figures do not wait for it.

### Problems met before a funnel drop (December 2026)

Project of 1.7 M events over 30 days, of which 474,000 `$network`, 38,000 `$error` and 19,000 `$rageclick`. Median of 5 runs in ms, on a machine busy
with other work (load average near 30, PostgreSQL held to 2 CPUs), so compare the two columns with each other and not with the tables above:

| Step (people who dropped) | List of dropped users | Problems they met |
|---|---|---|
| Strict, step 2 (81) | 4383 | 3657 |
| Strict, step 3 (5,314) | 6449 | 7342 |
| Strict, step 4 (10,956) | 7332 | 10379 |
| Loose, step 2 (57) | 3429 | 5795 |
| Loose, step 3 (3,459) | 3553 | 6627 |
| Loose, step 4 (9,135) | 7972 | 5408 |

Most of the time goes to the funnel itself, which both compute. The sessions are read by `(project_id, session_id, ts)`, one index walk per person,
for the 2,000 latest drops at most and one day on each side of the last event: about 320 ms of the plan at that limit.

### Session list filtered by cohort (December 2026)

Project of 1 M sessions over 30 days and 80,000 identity links. Median of 7 runs in ms for the first page (50 sessions), on a machine busy with other
work (load average near 27):

| Filter | Time |
|---|---|
| None | 4 |
| In / not in a cohort of 10 people | 7 / 5 |
| In an empty cohort | 12 |
| In / not in a cohort of 100,000 people | 590 / 638 |
| In a cohort of 100,000 people none of whom has a session | 2350 (5540 at worst) |

A session keeps the id it was recorded with, so the members are first turned into every id they were seen under. Up to 5,000 ids, they are passed to the
list as an array and the planner starts from `(project_id, distinct_id)`. Above, they are a subquery hashed once (64 MB of `work_mem` for that transaction)
and the list is walked from its latest session. A join, or one `EXISTS` per session, took more than 16 s on the same data. The last row of the table walks
every session of the period: on a slower machine it can reach the 8 s limit of the list, which answers 503 and asks for a narrower period.

Only web analytics remains at the limit (≈ 2 to 2.5 s, 3.4 s of cumulative time across its queries); see "Remaining work".

## What changed

1. **Covering indexes** (migration `20261101000000_analytics_perf`): `(project_id, name, ts) INCLUDE (organization_id, distinct_id, session_id, environment)` and
   `(project_id, ts) INCLUDE (organization_id, distinct_id, environment)`. `organization_id` is included because the RLS policy filters on it: without it, every row
   requires a heap visit. Scans by event name (trends, funnels, retention) become *index-only scans* (an up-to-date VACUUM is required, see ops).
   Replaces `events_project_id_name_ts_idx` (same leading columns).
2. **`pageview_facts`**: a narrow projection of `$pageview` / `$screen` (path, source, country, browser... already extracted), kept **exactly** up to date by
   two statement-level triggers on `events` (insert and delete, transition tables): ingestion, GDPR erasure (`DELETE ... distinct_id`), per-project retention
   and organization purge all go through them; `drop_old_event_partitions()` also deletes the facts of dropped partitions. Same key and same RLS as `events`.
   Used by paths and web analytics as long as the query has no filter on a free-form property (otherwise it falls back to `events`, with the same results). Measured
   ingestion overhead: ~1.2 ms per batch of 100 events (half of them pageviews). `SELECT rebuild_pageview_facts([project])` rebuilds it (repair, applied during the migration).
3. **Rewritten queries** (semantics unchanged):
   - hash-oriented plan (`preferHash`: `enable_sort`/`enable_mergejoin` off inside the transaction): the planner cannot estimate the number of groups of
     `COALESCE(il.distinct_id, e.distinct_id)` and was sorting/merging a million rows;
   - distinct users via a **bitmask** (one `bigint` per user, bit i = active in bucket i, ≤ 62 buckets, `bit_or` can be pre-aggregated by the workers,
     aggregated by raw id then by unified id): `unique` trends, web series, lifecycle, stickiness. Beyond 62 buckets, it falls back to the old path;
   - trends: no more double materialized CTE, a single pass per series (`GROUPING SETS`);
   - funnel: the breakdown value of the earliest event is obtained by joining on its timestamp instead of `array_agg ... ORDER BY` (which sorts all events);
   - paths: a single window pass (`lag`/`lead` + counter) detects "runs" of identical consecutive pages, replacing 5 chained windows; `"C"` collation for
     identifier sorts (binary sort, ~1.5× faster); total order `ts, id` (deterministic results). Since December 2026 it is one statement on one connection that
     also adds up and cuts every list (top entries, exits, transitions, links per step) in SQL, so the answer stays small whatever the number of distinct pages.
     It replaced 4 session shards run on 4 connections and added up in JS, which brought every (step, page, next page) group into memory. PostgreSQL does not run
     window functions in parallel workers, so the window pass now runs in the leader (the scan and the sort stay parallel). Measured on a loaded machine
     (load average 30 to 60): ~1.25× slower on `pageview_facts` (best p50 4.0 s against 3.2 s), and faster on the raw-events fallback (4.8 to 5.6 s against
     6.3 to 6.7 s), because the page path is now computed by the workers (it closes the sort key) instead of after the sort;
   - web analytics: 4 independent queries in parallel (sessions/bounce, series, entry pages, dimensions). The top 10 values are ranked by views, then distinct
     visitors are counted for the retained values only, via a bitmask per dimension.
4. `st_url_path` / `st_url_host` (immutable SQL functions) replace the inline expression: a single definition for the raw queries and the projection.

## Equivalence checks

- `src/e2e/analytics-perf.e2e.ts`: facts = rebuilt rows (trigger vs `rebuild_pageview_facts`), insert/erase/retention, web and paths identical via facts or via
  raw events (a filter forcing the fallback), bitmask paths = window paths on the same data, RLS isolation between organizations.
- The existing analytics tests (computed by hand) and the 51 e2e tests pass.
- Old/new code comparison (`dist-base` against `dist`) on 40,000 random events (anonymous aliases, Europe/Paris time zone with daylight saving changes, cohorts,
  environment/property/version filters, mid-day bounds, long periods): 379 calls, 0 differences (path lists compared without truncation:
  when counts tie, the order of ties, previously arbitrary, is now alphabetical).

## Remaining work / risks

- **Web analytics** ≈ 2 to 2.5 s (at the limit): ~10 scans of `pageview_facts` (7 dimensions, bitmasks, sessions, series, sorted entry page). Options: a per-session
  facts table, or ClickHouse if the volume goes far beyond the reference (gate G2/G5).
- Lifecycle scans the whole history for "first activity": cost is proportional to retention (395 days), not just the 30 days requested.
- Web analytics opens up to 4 transactions: size the connection pool accordingly (see ops). Paths uses one.
- Paths: the window pass is single-threaded (see above). If it becomes the bottleneck, the options are a per-session facts table or ClickHouse.
- Filters on a free-form property (or breakdown) read the heap's `props`: these queries do not benefit from the covering indexes.

## Errors list: people affected

The errors list counts people (unified id) per error over the selected period, names the main page and says what the last visitor saw. Measured on
420,000 events in one project, 120,000 of them `$error` over 800 errors (a few holding most occurrences), 30,000 people, load average 8 to 13:

| Request (25 errors per page, 30 days) | p50 / p95 |
|---|---|
| sorted by last seen | 1.1 / 1.4 s |
| sorted by people affected | 1.4 / 1.5 s |
| one noisy error (detail) | 0.9 / 1.0 s |

Most of that is one scan of the `$error` events of the period through `events_error_fingerprint_idx` (heap reads for the id and the address). Events are
counted by the id they were sent with before being mapped to the unified id, and paths are worked out once per distinct address. No rollup table: if a
project's errors grow well past this, the next step is a per-day (error, person) projection filled at ingestion, as `pageview_facts` is for page views.
