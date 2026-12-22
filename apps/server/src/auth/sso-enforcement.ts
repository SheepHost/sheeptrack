/**
 * What the core knows of organization SSO, which lives in ee/ (module `sso`). AuthService asks for this token before every
 * password path (login, sign-up, e-mail verification, reset, invitation). Nothing provides it in the community edition, so nothing
 * is ever enforced there: password login of every member keeps working, whatever an earlier configuration left in the database.
 */
export const SSO_ENFORCEMENT = Symbol.for('sheeptrack.sso-enforcement');

export interface SsoEnforcement {
  /**
   * True when the address belongs to a verified domain whose organization requires SSO and has a live connection. The provider does
   * not look at the `sso` module: an organization that lost it (licence expired, subscription ended) stays enforced until an owner
   * switches enforcement off or removes the connection.
   */
  enforcedFor(email: string): Promise<boolean>;
  /** True when at least one organization can sign its members in through its own provider (live connection, verified domain): the login page then offers it. */
  offered?(): Promise<boolean>;
}
