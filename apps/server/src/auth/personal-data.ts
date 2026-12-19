import { TenantContext, type TenantStore } from '../core/tenant-context.js';
import { CapabilityRequiredException, type CapabilityDetail } from './capabilities.js';

/**
 * Personal data inside routes that otherwise serve aggregates (module custom_roles). A custom role without `view_personal_data`
 * keeps the analyses, the dashboards and the replays, but not what names or singles out a person: property values (a breakdown
 * lists them, a property filter probes them one guess at a time), distinct ids and raw event properties.
 */
export const personalDataHidden = (store: TenantStore = TenantContext.get()): boolean => !!store.restriction?.removed.includes('view_personal_data');

/** The 403 for a request that asks for personal data through an otherwise allowed route. */
export const personalDataRefusal = (detail: CapabilityDetail, store: TenantStore = TenantContext.get()) =>
  new CapabilityRequiredException('view_personal_data', store.restriction!, store.principal?.kind === 'api_key', detail);

/** Throws the 403 when the caller's custom role hides personal data. */
export function refusePersonalData(detail: CapabilityDetail, store: TenantStore = TenantContext.get()): void {
  if (personalDataHidden(store)) throw personalDataRefusal(detail, store);
}

export const PERSONAL_DATA_DETAIL = {
  breakdown: { reason: 'breakdown', text: 'a breakdown lists the values of a property' },
  property_filter: { reason: 'property_filter', text: 'a property filter reveals the values it matches' },
  person_rule: { reason: 'person_rule', text: 'a cohort rule on person traits or event properties reveals the values it matches' },
  distinct_id: { reason: 'distinct_id', text: 'a filter on a user identifier' },
  share_link: { reason: 'share_link', text: 'a share link shows the sessions with their users and raw events to anyone holding it' },
  static_members: { reason: 'static_members', text: 'a fixed member list names users' },
  cohort: { reason: 'cohort', text: 'this cohort is a fixed list of users or picks them by property values' },
} satisfies Record<string, CapabilityDetail>;

/**
 * A cohort that singles people out: a fixed list of ids, or rules on person traits or event property values. Counting events of its
 * members answers "did this person do X", so a role without view_personal_data may neither write one nor filter an analysis by one.
 */
export function cohortNamesPeople(kind: string, definition: unknown): boolean {
  if (kind === 'static') return true;
  const rules = (definition as { rules?: unknown } | null)?.rules;
  return Array.isArray(rules) && rules.some((r: { type?: unknown; properties?: unknown }) => r?.type === 'person' || (Array.isArray(r?.properties) && r.properties.length > 0));
}

/** A URL down to origin and path (or the path alone when relative): the query string and the fragment often carry e-mails, tokens or ids. */
export const pathOnly = (url: unknown): string | null => {
  if (typeof url !== 'string' || !url) return null;
  try { const u = new URL(url); return `${u.origin}${u.pathname}`; } catch { return url.split(/[?#]/, 1)[0] || null; }
};
