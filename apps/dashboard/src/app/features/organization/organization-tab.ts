/** The tabs a link can open directly; the page has others (audit, s3…) reached by clicking. */
export type OrganizationTab = 'members' | 'plan' | 'sso' | 'usage';

/**
 * The tab the organization page opens on. Back from Stripe Checkout (?billing=…) or ?tab=plan: Plan, whose billing card confirms the
 * outcome. ?tab=sso and ?tab=usage open theirs; anything else opens Members.
 */
export function initialTab(q: { has(name: string): boolean; get(name: string): string | null }): OrganizationTab {
  if (q.has('billing')) return 'plan';
  const tab = q.get('tab');
  return tab === 'plan' || tab === 'sso' || tab === 'usage' ? tab : 'members';
}
