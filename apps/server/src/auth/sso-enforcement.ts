/**
 * What the core knows of organization SSO, which lives in ee/ (module `sso`). AuthService asks for this token before every
 * password path (login, sign-up, e-mail verification, reset, invitation). Nothing provides it in the community edition, so nothing
 * is ever enforced there: password login of every member keeps working, whatever an earlier configuration left in the database.
 */
export const SSO_ENFORCEMENT = Symbol.for('sheeptrack.sso-enforcement');

export interface SsoEnforcement {
  /**
   * True when the address belongs to a verified domain whose organization requires SSO, has a live connection, and still has the
   * `sso` module. An organization that lost the module (licence expired, subscription ended) is not enforced.
   */
  enforcedFor(email: string): Promise<boolean>;
}
