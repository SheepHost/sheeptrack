/** Operator forms for credits: a manual adjustment, the packs and the rates. Errors are i18n keys. */

export type Grant = { ok: true; points: number; reason: string } | { ok: false; errors: Record<string, string> };

export function parseGrant(pointsText: string, reasonText: string): Grant {
  const errors: Record<string, string> = {};
  const p = pointsText.trim();
  const points = /^[-+]?\d{1,10}$/.test(p) ? Number(p) : Number.NaN;
  if (!Number.isInteger(points) || points === 0 || Math.abs(points) > 1_000_000_000) errors['points'] = 'admin.credits.pointsInvalid';
  const reason = reasonText.trim();
  if (!reason || reason.length > 200) errors['reason'] = 'admin.credits.reasonInvalid';
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, points, reason };
}

export interface PackDraft { id: string; points: string; prices: Record<string, string> }
export interface PackOut { id: string; points: number; prices: Record<string, number> }

/** Major units ("10", "10.5", "10,50") to the smallest unit (1050); null when it is not a positive amount with at most 2 decimals. */
export function toMinor(text: string): number | null {
  const t = text.trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}
export const toMajor = (minor: number) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2));

/**
 * Packs as typed in the form, checked the way the server checks them (so the operator sees the field, not a 400): an id, whole points
 * from 1, a price in at least one currency, each at least 0.50. An empty price cell means "not sold in that currency".
 */
export function parsePacks(drafts: PackDraft[]): { ok: true; packs: PackOut[] } | { ok: false; errors: Record<string, string> } {
  const errors: Record<string, string> = {};
  const seen = new Set<string>();
  const packs = drafts.map((d, i) => {
    const id = d.id.trim().toLowerCase();
    if (!/^[a-z0-9_-]{1,20}$/.test(id)) errors[`${i}.id`] = 'admin.credits.idInvalid';
    else if (seen.has(id)) errors[`${i}.id`] = 'admin.credits.idTwice';
    seen.add(id);
    const points = /^\d{1,10}$/.test(d.points.trim()) ? Number(d.points.trim()) : 0;
    if (!(points >= 1 && points <= 1_000_000_000)) errors[`${i}.points`] = 'admin.credits.pointsPackInvalid';
    const prices: Record<string, number> = {};
    for (const [cur, text] of Object.entries(d.prices)) {
      if (!text.trim()) continue;
      const m = toMinor(text);
      if (m === null || m < 50) errors[`${i}.${cur}`] = 'admin.credits.priceInvalid';
      else prices[cur] = m;
    }
    // No valid price and no price error already shown on this row: say a price is needed.
    if (!Object.keys(prices).length && !Object.keys(d.prices).some((cur) => errors[`${i}.${cur}`])) errors[`${i}.price`] = 'admin.credits.priceNeeded';
    return { id, points, prices };
  });
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, packs };
}

export function parseRates(r: Record<'events_per_1000' | 'replay_session' | 'replay_100mb', string>) {
  const errors: Record<string, string> = {};
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(r)) {
    if (!/^\d{1,7}$/.test(v.trim())) errors[k] = 'admin.credits.rateInvalid';
    else out[k] = Number(v.trim());
  }
  return Object.keys(errors).length ? { ok: false as const, errors } : { ok: true as const, rates: out as Record<'events_per_1000' | 'replay_session' | 'replay_100mb', number> };
}
