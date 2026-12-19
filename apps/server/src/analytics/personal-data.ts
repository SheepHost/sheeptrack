import { PERSONAL_DATA_DETAIL } from '../auth/personal-data.js';

const listed = (v: unknown) => Array.isArray(v) && v.length > 0;
const any = (items: unknown, pick: (x: Record<string, unknown>) => unknown) =>
  Array.isArray(items) && items.some((x) => !!x && typeof x === 'object' && listed(pick(x as Record<string, unknown>)));

/**
 * What in an analysis (its parameters, as POST /analytics/<type> and a saved widget take them) would show property values to a
 * member whose custom role removed view_personal_data: a breakdown lists them, a property filter (global, on a series, on a step or
 * on the starting event of a retention) answers whether a value exists, one guess at a time. Null when the query uses neither.
 */
export function personalDataUse(q: unknown): (typeof PERSONAL_DATA_DETAIL)['breakdown' | 'property_filter'] | null {
  if (!q || typeof q !== 'object') return null;
  const p = q as Record<string, unknown>;
  const breakdown = p['breakdown'] as { property?: unknown } | undefined;
  if (breakdown && typeof breakdown === 'object' && breakdown.property !== undefined) return PERSONAL_DATA_DETAIL.breakdown;
  const filters = p['filters'] as { properties?: unknown } | undefined;
  if (listed(filters?.properties) || listed(p['startProperties'])) return PERSONAL_DATA_DETAIL.property_filter;
  if (any(p['series'], (s) => s['properties']) || any(p['steps'], (s) => s['properties'])) return PERSONAL_DATA_DETAIL.property_filter;
  return null;
}
