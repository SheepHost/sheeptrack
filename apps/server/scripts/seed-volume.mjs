// NFR-02 / NFR-05: loads the reference volume (100k events/day and 5k sessions/day over 30 days, one project)
// and measures p95 of the analysis queries through the real PgEventStore.
//   pnpm build && node --env-file=.env scripts/seed-volume.mjs [--days 30] [--events-per-day 100000] [--runs 20] [--keep] [--explain]
//   --keep leaves the org in place; --reuse benchmarks the one left by a previous --keep (no seeding); --only <text> runs the cases whose name contains it;
//   DIST=<dir> benchmarks another build of the server (default ../dist), e.g. a copy of the previous release to compare before/after.
// The test org is removed at the end unless --keep. Never run it against production.
import { performance } from 'node:perf_hooks';
import pg from 'pg';

const arg = (name, def) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? Number(process.argv[i + 1]) : def; };
const DAYS = arg('days', 30), PER_DAY = arg('events-per-day', 100_000), SESSIONS = arg('sessions-per-day', 5_000), RUNS = arg('runs', 20);
const USERS = 20_000;
const keep = process.argv.includes('--keep'), explain = process.argv.includes('--explain'), reuse = process.argv.includes('--reuse');

const owner = new pg.Client({ connectionString: process.env.DATABASE_MIGRATE_URL });
await owner.connect();
await owner.query('SELECT ensure_event_partitions(3, 1)');
let orgId, projectId;
if (reuse) { // --reuse: benchmark the project left by a previous --keep run
  ({ rows: [{ id: projectId, organization_id: orgId }] } = await owner.query(`SELECT id, organization_id FROM projects WHERE name = 'seed-volume' ORDER BY created_at DESC LIMIT 1`));
}
const count = reuse ? (await owner.query('SELECT count(*)::int AS n FROM events WHERE project_id = $1', [projectId])).rows[0].n : await seed();
async function seed() {
const { rows: [org] } = await owner.query(`INSERT INTO organizations (name) VALUES ('seed-volume') RETURNING id`);
const { rows: [project] } = await owner.query(
  `INSERT INTO projects (organization_id, name, public_key, timezone) VALUES ($1, 'seed-volume', $2, 'Europe/Paris') RETURNING id`, [org.id, `pk_seed_${Date.now()}`]);
orgId = org.id; projectId = project.id;
console.log(`org ${orgId} project ${projectId}`);

const t0 = performance.now();
for (let d = DAYS - 1; d >= 0; d--) {
  // Funnel-shaped traffic: pageviews 40 %, then a decreasing product funnel, then noise.
  await owner.query(`
    INSERT INTO events (project_id, organization_id, id, ts, name, distinct_id, session_id, environment, props)
    SELECT $1, $2, gen_random_uuid(), ts, name, uid, 'ses_' || $4::int || '_' || (random() * $5)::int, 'prod',
           jsonb_build_object('url', 'https://shop.example/' || (ARRAY['home','pricing','docs','blog','p/1','p/2','p/3','cart','checkout','signup'])[1 + (random() * 9)::int],
                              'country', (ARRAY['FR','DE','US','GB','ES'])[1 + (random() * 4)::int],
                              'browser', (ARRAY['chrome','firefox','safari'])[1 + (random() * 2)::int],
                              'utm_source', (ARRAY['google','newsletter','twitter'])[1 + (random() * 2)::int],
                              'value', (random() * 100)::int)
    FROM (SELECT date_trunc('day', now()) - ($4::int || ' days')::interval + random() * interval '1 day' AS ts,
                 'u' || (random() * $6)::int AS uid, random() AS r FROM generate_series(1, $3::int)) g,
         LATERAL (SELECT CASE WHEN r < 0.40 THEN '$pageview' WHEN r < 0.60 THEN 'view_item' WHEN r < 0.66 THEN 'add_to_cart'
                              WHEN r < 0.68 THEN 'checkout' WHEN r < 0.685 THEN 'purchase' WHEN r < 0.80 THEN '$autocapture' ELSE 'custom_event' END AS name) n
    WHERE ts < now() ORDER BY ts`, [projectId, orgId, PER_DAY, d, SESSIONS, USERS]); // arrival order = time order, like real ingestion
  await owner.query(`
    INSERT INTO sessions (project_id, organization_id, id, distinct_id, started_at, ended_at, duration_ms, country)
    SELECT $1, $2, 'ses_' || $4::int || '_' || i, 'u' || (random() * $5)::int,
           date_trunc('day', now()) - ($4::int || ' days')::interval + random() * interval '23 hours', date_trunc('day', now()) - ($4::int || ' days')::interval + interval '23 hours', (random() * 600000)::int, 'FR'
    FROM generate_series(0, $3::int - 1) i ON CONFLICT DO NOTHING`, [projectId, orgId, SESSIONS, d, USERS]);
  if (d % 5 === 0) console.log(`seeded day -${d}`);
}
await owner.query(`INSERT INTO identity_links (project_id, organization_id, anonymous_id, distinct_id)
  SELECT $1, $2, 'u' || i, 'ident_' || i FROM generate_series(0, 1999) i`, [projectId, orgId]);
await owner.query('ANALYZE events'); await owner.query('ANALYZE identity_links'); await owner.query('ANALYZE sessions');
const [{ count }] = (await owner.query('SELECT count(*)::int AS count FROM events WHERE project_id = $1', [projectId])).rows;
console.log(`seeded ${count} events in ${((performance.now() - t0) / 1000).toFixed(0)} s`);

  return count;
}

const dist = process.env.DIST ?? '../dist';
const { PrismaService } = await import(`${dist}/core/prisma.service.js`);
const { PgEventStore } = await import(`${dist}/analytics/pg-event-store.js`);
const prisma = new PrismaService();
const store = new PgEventStore(prisma);
const scope = { orgId, projectId, tz: 'Europe/Paris' };
const filters = { from: new Date(Date.now() - DAYS * 86400_000), to: new Date() };
const steps = ['view_item', 'add_to_cart', 'checkout', 'purchase'].map((event) => ({ event }));

const revenue = { event: 'purchase', amountProperty: 'value', currency: 'EUR' };

const cases = {
  'trends (1 series + breakdown, day)': () => store.trends(scope, { filters, interval: 'day', series: [{ id: 'A', event: '$pageview', math: 'unique' }], breakdown: { property: 'country' } }),
  'trends (3 series, day)': () => store.trends(scope, { filters, interval: 'day', series: [{ id: 'A', event: '$pageview', math: 'unique' }, { id: 'B', event: 'purchase' }, { id: 'C', event: 'view_item', math: 'p90', property: 'value' }] }),
  'trends (3 series + compare, day)': () => store.trends(scope, { filters, interval: 'day', series: [{ id: 'A', event: '$pageview', math: 'unique' }, { id: 'B', event: 'purchase' }, { id: 'C', event: 'view_item', math: 'p90', property: 'value' }], compare: true }),
  'trends (total, hour)': () => store.trends(scope, { filters, interval: 'hour', series: [{ id: 'A', event: '$pageview' }] }),
  'funnel (4 steps, strict, 7 d window)': () => store.funnel(scope, { filters, steps, windowSeconds: 7 * 86400 }),
  'funnel (4 steps, loose, breakdown)': () => store.funnel(scope, { filters, steps, windowSeconds: 7 * 86400, order: 'loose', breakdown: { property: 'utm_source' } }),
  'retention (day, 8 periods)': () => store.retention(scope, { filters, startEvent: 'view_item', returnEvent: '$pageview', period: 'day', periods: 8 }),
  'retention (week, 4 periods)': () => store.retention(scope, { filters, startEvent: '$pageview', returnEvent: '$pageview', period: 'week', periods: 4 }),
  'paths (5 steps)': () => store.paths(scope, { filters, steps: 5 }),
  'lifecycle (day)': () => store.lifecycle(scope, { filters, interval: 'day' }),
  'stickiness (day)': () => store.stickiness(scope, { filters, interval: 'day' }),
  'web analytics': () => store.web(scope, { filters }),
  'revenue by source (purchase)': () => store.revenue(scope, filters, revenue),
  'revenue by source (10x the purchases)': () => store.revenue(scope, filters, { ...revenue, event: 'add_to_cart' }),
  'revenue, funnel (strict, breakdown)': () => store.funnel(scope, { filters, steps, windowSeconds: 7 * 86400, breakdown: { property: 'utm_source' }, revenue }),
  'revenue, funnel (loose, breakdown)': () => store.funnel(scope, { filters, steps, windowSeconds: 7 * 86400, order: 'loose', breakdown: { property: 'utm_source' }, revenue }),
  'attribution (purchase, source)': () => store.attribution(scope, { filters, conversionEvent: 'purchase', dimension: 'source' }),
  'revenue, attribution (checkout, source)': () => store.attribution(scope, { filters, conversionEvent: 'checkout', dimension: 'source', revenue }),
  'revenue, preview of a setting': () => store.revenuePreview(scope, filters, revenue),
  'revenue, suggestions': () => store.revenueSuggestions(scope, filters, 'purchase'),
};

const p = (xs, q) => xs.slice().sort((a, b) => a - b)[Math.min(xs.length - 1, Math.ceil(q * xs.length) - 1)];
console.log(`\n${RUNS} runs each, ${DAYS} days, ${count} events\n${'query'.padEnd(42)} p50 ms   p95 ms   max ms`);
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : '';
for (const [name, fn] of Object.entries(cases)) {
  if (!name.includes(only)) continue;
  const times = [];
  try {
    await fn(); // warm-up (plan + cache)
    for (let i = 0; i < RUNS; i++) { const s = performance.now(); await fn(); times.push(performance.now() - s); }
    console.log(`${name.padEnd(42)} ${p(times, 0.5).toFixed(0).padStart(6)}   ${p(times, 0.95).toFixed(0).padStart(6)}   ${Math.max(...times).toFixed(0).padStart(6)}  ${p(times, 0.95) < 2000 ? 'OK' : 'SLOW (> 2 s)'}`);
  } catch (e) { console.log(`${name.padEnd(42)} FAILED: ${e.message.split('\n').pop()}`); }
}

if (explain) {
  // Index use check: the 30-day window must be an index (project_id, ts) / (project_id, name, ts) range, not a sequential scan.
  const plan = await owner.query(`EXPLAIN SELECT count(*) FROM events WHERE project_id = $1 AND name = 'purchase' AND ts >= now() - interval '30 days'`, [projectId]);
  console.log('\n' + plan.rows.map((r) => r['QUERY PLAN']).join('\n'));
  const plan2 = await owner.query(`EXPLAIN SELECT count(*) FROM events WHERE project_id = $1 AND ts >= now() - interval '30 days'`, [projectId]);
  console.log('\n' + plan2.rows.map((r) => r['QUERY PLAN']).join('\n'));
}

await prisma.$disconnect();
if (!keep) {
  await owner.query('DELETE FROM events WHERE project_id = $1', [projectId]);
  await owner.query('DELETE FROM organizations WHERE id = $1', [orgId]);
  await owner.query('VACUUM events');
  console.log('\ntest org removed');
}
await owner.end();
