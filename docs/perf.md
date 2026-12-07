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
   - paths: a single window pass (`lag`/`lead` + counter) detects "runs" of identical consecutive pages, replacing 5 chained windows; 4 session shards (hash)
     run in parallel and are summed; `"C"` collation for identifier sorts (binary sort, ~1.5× faster); total order `ts, id` (deterministic results);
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
- Parallel analyses open up to 4 transactions (paths, web): size the connection pool accordingly (see ops).
- Filters on a free-form property (or breakdown) read the heap's `props`: these queries do not benefit from the covering indexes.
