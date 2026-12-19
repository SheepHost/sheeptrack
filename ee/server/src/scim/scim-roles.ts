import type { Role } from '@sheeptrack/server/generated/prisma/enums.js';
import { ROLE_RANK } from '@sheeptrack/server/auth/decorators.js';

/** Roles a group can map to. Ownership is never handed out by an identity provider. */
export const GROUP_ROLES = ['viewer', 'member', 'admin'] as const satisfies readonly Role[];
export type GroupRole = (typeof GROUP_ROLES)[number];
export const isGroupRole = (v: unknown): v is GroupRole => typeof v === 'string' && (GROUP_ROLES as readonly string[]).includes(v);

/**
 * What decides the organization role of a provisioned member. One place, so the `custom_roles` module can take it over later: it would
 * provide its own mapper under SCIM_ROLE_MAPPER (a global provider of the ee edition) and map groups to custom roles, without the SCIM
 * code changing. Until then the built-in mapper below applies.
 */
export const SCIM_ROLE_MAPPER = Symbol.for('sheeptrack.scim-role-mapper');

export interface ScimRoleInput {
  /** Roles of the groups the person is in (only groups with a role). */
  groupRoles: GroupRole[];
  /** True when at least one group of the organization has a role: SCIM then manages roles. */
  orgMapsRoles: boolean;
  defaultRole: GroupRole;
  current: Role;
}

export interface ScimRoleMapper {
  /** The role to give, or null to leave the current one alone. Never called for an owner. */
  roleFor(input: ScimRoleInput): Role | null;
}

/**
 * Built-in rule: as soon as one group of the organization has a role, a provisioned member gets the highest role of their groups, or
 * the default role when they are in none. Before any group has a role, roles stay as set in SheepTrack (SCIM only adds and removes).
 */
export const defaultRoleMapper: ScimRoleMapper = {
  roleFor({ groupRoles, orgMapsRoles, defaultRole }) {
    if (!orgMapsRoles) return null;
    return groupRoles.reduce<GroupRole>((best, r) => (ROLE_RANK[r] > ROLE_RANK[best] ? r : best), groupRoles.length ? groupRoles[0] : defaultRole);
  },
};
