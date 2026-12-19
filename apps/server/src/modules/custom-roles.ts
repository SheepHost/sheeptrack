import type { Restriction } from '../auth/capabilities.js';

/**
 * What the core knows of custom roles, which live in ee/ (module `custom_roles`). The global guard asks this token for the custom role
 * a membership (or a project override) points to. The tables are in the core schema; reading and applying a role is the edition's job.
 *
 *  - Commercial edition loaded: the stored role applies, whether or not the organization still has the module. A lapsed module stops
 *    the creation, editing and assignment of roles, never their effect, so access is not widened behind the owner's back.
 *  - No edition (community build, SHEEPTRACK_EE=off): nothing provides the token, and a member with a custom role falls back to the
 *    strictest access (`strictFallback`: viewer without any capability) until an admin assigns a built-in role.
 */
export const CUSTOM_ROLES = Symbol.for('sheeptrack.custom-roles');

export interface CustomRoleResolver {
  /** The custom role `roleId` of the organization, or null when it does not exist (the caller then applies the strict fallback). */
  resolve(orgId: string, roleId: string): Promise<Restriction | null>;
}
