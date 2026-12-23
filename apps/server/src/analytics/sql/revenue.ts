import { FROM_EVENTS, FROM_FACTS, UID, avoidNestedLoops, hostSql, num, preferHash, raw, sql, whereSql, type Filters, type Run, type Scope, type Sql } from './common.js';

/** Project setting: the purchase event, the property holding its amount, and the currency (one ISO 4217 code, or the property naming it). */
export interface RevenueSpec { event: string; amountProperty: string; currency?: string; currencyProperty?: string }
/** `currency` is null for amounts sent without a readable currency code: shown apart, never added to the others. */
export interface Money { currency: string | null; amount: number }
export interface Revenue {
  /** People with at least one purchase (an amount of zero counts, a refund alone does not). */
  buyers: number;
  /** Purchase events with an amount of zero or more. */
  purchases: number;
  /** One line per currency, refunds deducted. Amounts of different currencies are never added together. */
  amounts: Money[];
}
export interface RankedRevenue extends Revenue { value: string }
export interface RevenueResult extends Revenue {
  /** False when the project has no revenue setting: everything else is then empty. */
  configured: boolean;
  /** Each purchase counts for the last traffic source and campaign its buyer came from (same rule as the last touch of the attribution). */
  sources: RankedRevenue[];
  campaigns: RankedRevenue[];
}
export interface RevenuePreview extends Revenue {
  /** Events with that name in the period, whatever their amount. */
  events: number;
  /** Events with a negative amount. */
  refunds: number;
  /** Events left out because the amount is missing or is not a number. */
  ignored: number;
}
export interface RevenueSuggestions {
  /** Events of the last 30 days whose name looks like a purchase, most frequent first. */
  events: { name: string; count: number }[];
  /** Properties of the asked event that hold numbers, the ones named like an amount first. */
  amounts: { key: string; count: number; likely: boolean }[];
  /** Properties of the asked event that only hold currency codes, with the codes seen. */
  currencies: { key: string; codes: string[] }[];
}

/** Larger than any real order: a number past it is a timestamp in nanoseconds or an id sent by mistake, and one of them would drown every total. */
export const MAX_AMOUNT = 1e12;

/**
 * Amount held by a jsonb value: a JSON number, or a string that is entirely a number ("19.90", " -5 "). Null for everything else
 * ("NaN", "19,90", "EUR 5", true, a list) and past MAX_AMOUNT (the pattern stops at 12 digits). Negative amounts are refunds and are kept.
 */
export const amountOf = (v: Sql): Sql => sql`(CASE jsonb_typeof(${v})
    WHEN 'number' THEN CASE WHEN abs((${v} #>> '{}')::numeric) < ${MAX_AMOUNT}::numeric THEN (${v} #>> '{}')::numeric END
    WHEN 'string' THEN CASE WHEN btrim(${v} #>> '{}') ~ '^[+-]?([0-9]{1,12}([.][0-9]{1,15})?|[.][0-9]{1,15})$' THEN btrim(${v} #>> '{}')::numeric END
  END)`;
export const amountSql = (key: string): Sql => amountOf(sql`(e.props -> ${key}::text)`);

const ISO_CURRENCIES: readonly string[] = Intl.supportedValuesOf('currency');
export const isCurrencyCode = (v: unknown): v is string => typeof v === 'string' && ISO_CURRENCIES.includes(v);

/**
 * Upper-case currency code of a purchase; '' when the property does not hold an ISO 4217 code. Only known codes come out: whatever the
 * property chosen, a total never shows its other values (they may be names).
 */
export const currencySql = (r: RevenueSpec): Sql => {
  if (!r.currencyProperty) return sql`${r.currency ?? ''}::text`;
  const code = sql`upper(btrim(e.props ->> ${r.currencyProperty}::text))`;
  return sql`(CASE WHEN ${code} = ANY(${[...ISO_CURRENCIES]}::text[]) THEN ${code} ELSE '' END)`;
};

/** Purchase events (uid, ts, amount, cur) of the filters; `amount` is null when it cannot be read. */
export const purchasesSql = (s: Scope, f: Filters, r: RevenueSpec): Sql => sql`
  SELECT ${UID} AS uid, e.ts, ${amountSql(r.amountProperty)} AS amount, ${currencySql(r)} AS cur
  FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [sql`e.name = ${r.event}::text`])}`;

/** Figures of a set of purchases (uid, amount, cur), one row per currency plus one with `cur` null for all of them (buyers count once there). */
export const REVENUE_COLS = sql`CASE WHEN grouping(cur) = 0 THEN cur END AS cur, sum(amount)::float8 AS amount,
  (count(DISTINCT uid) FILTER (WHERE amount >= 0))::int AS buyers, (count(*) FILTER (WHERE amount >= 0))::int AS purchases`;
export interface RevenueRow { cur: string | null; amount: number | null; buyers: number; purchases: number }

/** Reads the rows of REVENUE_COLS. With a fixed currency there is always one amount, zero included. */
export function toRevenue(rows: RevenueRow[], r: RevenueSpec): Revenue {
  const all = rows.find((x) => x.cur === null);
  const amounts = rows.filter((x) => x.cur !== null).sort((a, b) => Number(!a.cur) - Number(!b.cur) || num(b.purchases) - num(a.purchases) || (a.cur! < b.cur! ? -1 : 1))
    .map((x) => ({ currency: x.cur || null, amount: num(x.amount) }));
  if (!amounts.length && r.currency && !r.currencyProperty) amounts.push({ currency: r.currency, amount: 0 });
  return { buyers: num(all?.buyers), purchases: num(all?.purchases), amounts };
}

// ---------- acquisition ----------

/** A touch: utm_source, else the referrer when it is not a page of the site itself (`own`, or the host of the page visited). Null when there is none. */
const touchSource = (own: string[]): Sql => {
  const ref = hostSql(sql`e.props ->> 'referrer'`);
  return sql`COALESCE(NULLIF(e.props ->> 'utm_source', ''), CASE WHEN ${ref} IS DISTINCT FROM ${hostSql(sql`e.props ->> 'url'`)} AND ${ref} <> ALL(${own}::text[]) THEN ${ref} END)`;
};

/** Page views read to learn the hosts of the site. */
const HOST_SAMPLE = 2000;
/**
 * Hosts the site is served from, read on its latest page views. A shop often sends people from www.example.com to
 * checkout.example.com: without this, every sale would be credited to the shop's own pages.
 */
export async function ownHosts(run: Run, s: Scope, f: Filters): Promise<string[]> {
  const rows = await run<{ h: string }>(sql`
    SELECT DISTINCT ${hostSql(sql`x.url`)} AS h FROM (
      SELECT e.props ->> 'url' AS url FROM events e WHERE ${whereSql(s, { from: f.from, to: f.to }, [sql`e.name = '$pageview'`])} ORDER BY e.ts DESC LIMIT ${HOST_SAMPLE}::int) x
    WHERE ${hostSql(sql`x.url`)} IS NOT NULL`);
  return rows.map((r) => r.h);
}

/**
 * Joins to each row of `c` its `u.ids`: the raw ids whose events count as its user, their own and the anonymous ids merged into it.
 * One index lookup per row, never a join on `c.uid`: the planner takes `c` for a few rows and would nest the two.
 */
export const rawIdsSql = (s: Scope): Sql => sql`CROSS JOIN LATERAL (
    SELECT c.uid || ARRAY(SELECT l.anonymous_id FROM identity_links l WHERE l.project_id = ${s.projectId}::uuid AND l.distinct_id = c.uid) AS ids) u`;

/**
 * The first (ASC) or last (DESC) touch before `c.ts`, at most `lookbackDays` old. One walk of the (project, distinct_id, ts) index per raw
 * id of the user `u`, in time order, that stops at the first event that is a touch. `cols` reads src, med and cmp.
 */
export const touchSql = (s: Scope, own: string[], lookbackDays: number, dir: 'ASC' | 'DESC', cols: Sql, alias: string): Sql => sql`LEFT JOIN LATERAL (
    SELECT ${cols} FROM unnest(u.ids) AS raw_id(id), LATERAL (
      SELECT e.ts, ${touchSource(own)} AS src, NULLIF(e.props ->> 'utm_medium', '') AS med, NULLIF(e.props ->> 'utm_campaign', '') AS cmp
      FROM events e
      WHERE e.project_id = ${s.projectId}::uuid AND e.distinct_id = raw_id.id
        AND e.ts >= c.ts - ${lookbackDays}::int * interval '1 day' AND e.ts <= c.ts AND ${touchSource(own)} IS NOT NULL
      ORDER BY e.ts ${raw(dir)} LIMIT 1) t
    ORDER BY t.ts ${raw(dir)} LIMIT 1) ${raw(alias)} ON true`;

export const REVENUE_LOOKBACK_DAYS = 30;
/** Sources and campaigns returned, the ones with the most buyers first. */
const REVENUE_VALUES = 1000;

/**
 * Buyers and revenue of the period, in total, per source and per campaign. The filters select the purchases; the visits that led to them
 * are any of the buyer's. The last touch is the one of the attribution (`touchSql`), found another way because the overview asks for it
 * each time it opens: the purchase itself when it carries one (web SDK), else the latest page view that does. That is one scan of
 * pageview_facts over the period and the 30 days before it, whatever the number of purchases, instead of one lookup per purchase.
 */
export async function revenueBySource(run: Run, s: Scope, f: Filters, r: RevenueSpec): Promise<RevenueResult> {
  const own = await ownHosts(run, s, f);
  await preferHash(run);
  await avoidNestedLoops(run);
  const seen = { from: new Date(f.from.getTime() - REVENUE_LOOKBACK_DAYS * 86400_000), to: f.to };
  // Time first, in fixed-width digits: the largest key of a purchase is its latest touch, in one hash aggregate and no sort.
  const key = sql`max((lpad((extract(epoch FROM t.ts) * 1000000)::bigint::text, 17, '0') || t.source || E'\\x1f' || COALESCE(t.campaign, '')) COLLATE "C")`;
  const rows = await run<RevenueRow & { dim: number; v: string | null }>(sql`
    WITH c AS MATERIALIZED (
      SELECT row_number() OVER () AS n, p.* FROM (
        SELECT ${UID} AS uid, e.ts, ${amountSql(r.amountProperty)} AS amount, ${currencySql(r)} AS cur, ${touchSource(own)} AS src, NULLIF(e.props ->> 'utm_campaign', '') AS cmp
        FROM ${FROM_EVENTS} WHERE ${whereSql(s, f, [sql`e.name = ${r.event}::text`])}) p WHERE amount IS NOT NULL),
    visits AS (
      SELECT c.n, substr(${key}, 18) AS k FROM c JOIN (
        SELECT ${UID} AS uid, e.ts, e.source, e.campaign FROM ${FROM_FACTS}
        WHERE ${whereSql(s, seen, [sql`e.source <> '(direct)'`, sql`e.source <> ALL(${own}::text[])`], true)}) t
        ON t.uid = c.uid AND t.ts <= c.ts AND t.ts >= c.ts - ${REVENUE_LOOKBACK_DAYS}::int * interval '1 day'
      WHERE c.src IS NULL GROUP BY c.n),
    credited AS MATERIALIZED (
      SELECT c.uid, c.amount, c.cur, COALESCE(c.src, split_part(v.k, E'\\x1f', 1), '(direct)') AS source,
        CASE WHEN c.src IS NOT NULL THEN COALESCE(c.cmp, '(none)') WHEN v.k IS NULL THEN '(direct)' ELSE COALESCE(NULLIF(split_part(v.k, E'\\x1f', 2), ''), '(none)') END AS campaign
      FROM c LEFT JOIN visits v ON v.n = c.n)
    SELECT 0 AS dim, NULL::text AS v, ${REVENUE_COLS} FROM credited GROUP BY GROUPING SETS ((), (cur))
    UNION ALL SELECT 1, source, ${REVENUE_COLS} FROM credited GROUP BY GROUPING SETS ((source), (source, cur))
    UNION ALL SELECT 2, campaign, ${REVENUE_COLS} FROM credited GROUP BY GROUPING SETS ((campaign), (campaign, cur))`);
  const total = toRevenue(rows.filter((x) => num(x.dim) === 0), r);
  // Every line lists its currencies in the order of the total, so the same one comes first everywhere.
  const place = new Map(total.amounts.map((a, i) => [a.currency, i]));
  const ranked = (dim: number): RankedRevenue[] => {
    const by = new Map<string, RevenueRow[]>();
    for (const x of rows) if (num(x.dim) === dim) { const l = by.get(x.v!); if (l) l.push(x); else by.set(x.v!, [x]); }
    return [...by].map(([value, l]) => ({ value, ...toRevenue(l, r) })).map((x) => ({ ...x, amounts: x.amounts.sort((a, b) => place.get(a.currency)! - place.get(b.currency)!) }))
      .sort((a, b) => b.buyers - a.buyers || b.purchases - a.purchases || a.value.localeCompare(b.value)).slice(0, REVENUE_VALUES);
  };
  return { configured: true, ...total, sources: ranked(1), campaigns: ranked(2) };
}

// ---------- setting ----------

/** What a setting would give on the period, before it is saved. */
export async function revenuePreview(run: Run, s: Scope, f: Filters, r: RevenueSpec): Promise<RevenuePreview> {
  const rows = await run<RevenueRow & { events: number; refunds: number; ignored: number }>(sql`
    SELECT ${REVENUE_COLS}, count(*)::int AS events, (count(*) FILTER (WHERE amount < 0))::int AS refunds, (count(*) FILTER (WHERE amount IS NULL))::int AS ignored
    FROM (${purchasesSql(s, f, r)}) p GROUP BY GROUPING SETS ((), (cur))`);
  const all = rows.find((x) => x.cur === null);
  // A currency seen only on events whose amount cannot be read has no amount to show.
  return { ...toRevenue(rows.filter((x) => x.cur === null || x.amount !== null), r), events: num(all?.events), refunds: num(all?.refunds), ignored: num(all?.ignored) };
}

const PURCHASE_NAMES = [
  'purchase', 'purchased', 'purchase completed', 'purchase complete', 'purchase success', 'product purchased', 'order', 'order completed', 'order complete', 'order placed',
  'order paid', 'order confirmed', 'order created', 'checkout completed', 'checkout complete', 'checkout success', 'payment', 'payment succeeded', 'payment completed',
  'payment success', 'payment successful', 'payment received', 'transaction', 'transaction completed', 'sale', 'sale completed', 'booking completed', 'booking confirmed',
  'invoice paid', 'subscription purchased', 'subscription paid', 'achat', 'commande', 'commande validee', 'commande payee', 'commande confirmee', 'paiement', 'paiement reussi', 'paiement valide', 'vente',
];
/** Every usual spelling of the names above (order_completed, order-completed, orderCompleted, Order Completed...): an exact list, so the lookup stays on the (project, name, ts) index. */
export const PURCHASE_EVENTS: readonly string[] = [...new Set(PURCHASE_NAMES.flatMap((n) => {
  const w = n.split(' '), cap = (x: string) => x[0].toUpperCase() + x.slice(1);
  return [w.join('_'), w.join('-'), n, w.join('.'), w[0] + w.slice(1).map(cap).join(''), w.map(cap).join(''), w.map(cap).join(' '), cap(n), w.join('_').toUpperCase()];
}))];

/** Added by the SDKs to every event (packages/protocol, `props`): never the amount or the currency of a purchase. */
const CONTEXT_PROPS = new Set(['url', 'screen', 'referrer', 'lang', 'viewport_w', 'viewport_h', 'os', 'os_version', 'browser', 'browser_version', 'device_model', 'platform', 'app_version', 'app_build', 'network', 'orientation']);
const own = (key: string) => !key.startsWith('$') && !key.startsWith('utm_') && !CONTEXT_PROPS.has(key);
const AMOUNT_NAME = /amount|total|price|revenue|value|montant|prix|chiffre/i;
/** Latest events read to find the properties of a purchase. */
const SAMPLE = 2000;

export async function revenueSuggestions(run: Run, s: Scope, f: Filters, event?: string): Promise<RevenueSuggestions> {
  const events = await run<{ name: string; n: number }>(sql`
    SELECT e.name, count(*)::int AS n FROM events e WHERE ${whereSql(s, f, [sql`e.name = ANY(${[...PURCHASE_EVENTS]}::text[])`])}
    GROUP BY e.name ORDER BY n DESC, e.name LIMIT 20`);
  const props = event === undefined ? [] : await run<{ key: string; n: number; codes: string[] | null }>(sql`
    SELECT kv.key, count(${amountOf(sql`kv.value`)})::int AS n,
      CASE WHEN bool_and(kv.value #>> '{}' IS NULL OR btrim(kv.value #>> '{}') ~ '^([A-Za-z]{3})?$') AND count(DISTINCT upper(btrim(kv.value #>> '{}'))) <= 50
        THEN array_agg(DISTINCT upper(btrim(kv.value #>> '{}'))) FILTER (WHERE btrim(kv.value #>> '{}') <> '') END AS codes
    FROM (SELECT e.props FROM events e WHERE ${whereSql(s, f, [sql`e.name = ${event}::text`])} ORDER BY e.ts DESC LIMIT ${SAMPLE}::int) x, LATERAL jsonb_each(x.props) kv
    GROUP BY kv.key ORDER BY n DESC, kv.key LIMIT 500`);
  return {
    events: events.map((x) => ({ name: x.name, count: num(x.n) })),
    amounts: props.filter((p) => num(p.n) > 0 && own(p.key)).map((p) => ({ key: p.key, count: num(p.n), likely: AMOUNT_NAME.test(p.key) }))
      .sort((a, b) => Number(b.likely) - Number(a.likely) || b.count - a.count || a.key.localeCompare(b.key)).slice(0, 50),
    currencies: props.filter((p) => own(p.key) && p.codes?.length && p.codes.every(isCurrencyCode)).map((p) => ({ key: p.key, codes: [...p.codes!].sort() }))
      .sort((a, b) => Number(/curr|devise/i.test(b.key)) - Number(/curr|devise/i.test(a.key)) || a.key.localeCompare(b.key)).slice(0, 20),
  };
}

// ---------- experiments ----------

/** Per variant: exposed people, and the revenue of each of them after the exposure (people without a purchase count as zero). */
export interface VariantRevenue { variant: string; exposed: number; buyers: number; revenue: number; mean: number; variance: number }
/** Purchases of exposed people in another currency than the one measured: left out of the test. */
export interface RevenueOutcomes { variants: VariantRevenue[]; otherCurrencies: { currency: string | null; purchases: number }[] }

/** `expo` is the CTE of exposures (uid, variant, t0); `r.currency` is the currency measured, also when a property names it. */
export async function revenueOutcomes(run: Run, s: Scope, f: Filters, r: RevenueSpec, expo: Sql, windowSeconds?: number): Promise<RevenueOutcomes> {
  const rows = await run<{ variant: string | null; cur: string | null; exposed: number; buyers: number; revenue: number; mean: number; variance: number | null }>(sql`
    WITH ${expo},
    buys AS MATERIALIZED (
      SELECT p.uid, p.amount, p.cur FROM (${purchasesSql(s, f, r)}) p JOIN expo x ON x.uid = p.uid AND p.ts >= x.t0
        ${windowSeconds ? sql`AND p.ts <= x.t0 + ${windowSeconds}::int * interval '1 second'` : sql``}
      WHERE p.amount IS NOT NULL),
    per AS (SELECT uid, sum(amount) AS amt, bool_or(amount >= 0) AS buyer FROM buys WHERE cur = ${r.currency ?? ''}::text GROUP BY uid)
    SELECT x.variant, NULL::text AS cur, count(*)::int AS exposed, (count(*) FILTER (WHERE p.buyer))::int AS buyers, COALESCE(sum(p.amt), 0)::float8 AS revenue,
      avg(COALESCE(p.amt, 0))::float8 AS mean, var_samp(COALESCE(p.amt, 0))::float8 AS variance
    FROM expo x LEFT JOIN per p ON p.uid = x.uid GROUP BY x.variant
    UNION ALL
    SELECT NULL, cur, count(*)::int, 0, 0, 0, 0 FROM buys WHERE cur <> ${r.currency ?? ''}::text GROUP BY cur`);
  return {
    variants: rows.filter((x) => x.variant !== null).map((x) => ({ variant: x.variant!, exposed: num(x.exposed), buyers: num(x.buyers), revenue: num(x.revenue), mean: num(x.mean), variance: num(x.variance) }))
      .sort((a, b) => a.variant.localeCompare(b.variant)),
    otherCurrencies: rows.filter((x) => x.variant === null).map((x) => ({ currency: x.cur || null, purchases: num(x.exposed) })).sort((a, b) => b.purchases - a.purchases),
  };
}
