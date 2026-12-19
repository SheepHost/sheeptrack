import { I18n } from '../../core/i18n';
import { Capability, RoleRestriction } from '../../core/models';

/** Why a custom role keeps the user out of something, in plain words (the gate of a page, the notice next to a hidden action). */
export function deniedText(t: I18n['t'], r: RoleRestriction | null, cap: Capability): string {
  if (r?.inactive) return t('capability.inactive');
  return t('capability.hint', { role: r?.name ?? t('capability.yourRole'), action: t('capability.' + cap) });
}
