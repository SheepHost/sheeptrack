import { computed } from '@angular/core';
import { I18n } from '../../core/i18n';
import { Workspace } from '../../core/workspace';

/**
 * Breakdowns and property filters show property values, which are personal data: a custom role without `view_personal_data` cannot
 * use them (the server answers 403 capability_required). Same rule as the server (apps/server/src/analytics/personal-data.ts), so the
 * pages leave them out instead of sending a request that is refused.
 */
export type PersonalDataUse = 'breakdown' | 'property_filter';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const listed = (v: unknown) => Array.isArray(v) && v.length > 0;
const anyListed = (items: unknown, key: string) => Array.isArray(items) && items.some((x) => isRec(x) && listed(x[key]));

/** What in an analysis query (or saved widget parameters) needs view_personal_data, or null. */
export function personalDataUse(q: unknown): PersonalDataUse | null {
  if (!isRec(q)) return null;
  if (isRec(q['breakdown']) && q['breakdown']['property'] !== undefined) return 'breakdown';
  if ((isRec(q['filters']) && listed(q['filters']['properties'])) || listed(q['startProperties'])) return 'property_filter';
  if (anyListed(q['series'], 'properties') || anyListed(q['steps'], 'properties')) return 'property_filter';
  return null;
}

const dropProps = (items: unknown) => (Array.isArray(items) ? items.map((x) => (isRec(x) ? { ...x, properties: [] } : x)) : items);

/** The query without its breakdown and property filters (the rest unchanged). */
export function withoutPersonalData<T>(q: T): T {
  if (!isRec(q)) return q;
  const out: Rec = { ...q };
  delete out['breakdown'];
  delete out['startProperties'];
  if (isRec(q['filters'])) out['filters'] = { ...q['filters'], properties: undefined };
  if ('series' in q) out['series'] = dropProps(q['series']);
  if ('steps' in q) out['steps'] = dropProps(q['steps']);
  return out as T;
}

/** The member's custom role, for the notices that say what it hides. */
const roleName = (ws: Workspace, t: I18n['t']): string => ws.restriction()?.name ?? t('capability.yourRole');

/**
 * A notice that names the member's custom role (`key` takes `{role}`). A role the server cannot apply (commercial edition absent) has
 * only a stand-in name, so the member gets the text written for that case instead.
 */
export const roleNotice = (ws: Workspace, t: I18n['t'], key: string): string =>
  ws.restriction()?.inactive ? t('capability.inactive') : t(key, { role: roleName(ws, t) });

/**
 * For an analysis page: whether the member may use breakdowns and property filters, the query to send (without them when not), and
 * the line that says so (null when nothing is hidden).
 */
export function personalDataGuard(ws: Workspace, t: I18n['t']) {
  const allowed = computed(() => ws.can('view_personal_data'));
  return {
    allowed,
    /** `q` as it may be sent. */
    apply: <T>(q: T): T => (allowed() || q == null ? q : withoutPersonalData(q)),
    /** The notice next to the hidden controls: says what is left out of `q` when it had any. */
    notice: (q: unknown): string | null => {
      if (allowed()) return null;
      return roleNotice(ws, t, personalDataUse(q) ? 'ana.personalData.stripped' : 'ana.personalData.notice');
    },
  };
}
