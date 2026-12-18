import { ForbiddenException } from '@nestjs/common';
import type { Role } from '../generated/prisma/enums.js';

/**
 * Capabilities: the parts of a role that a custom role (module `custom_roles`) can take away. A custom role is a built-in base role
 * (viewer, member or admin) minus some of these, so it never grants more than its base role. Routes declare what they need with
 * @Capability() next to @MinRole(); the global guard refuses with 403 `capability_required` when the caller's custom role removed it.
 * Members without a custom role (and owners, who can never have one) hold every capability their built-in role reaches.
 */
export const CAPABILITIES = [
  'view_replays',
  'view_personal_data',
  'export_data',
  'manage_flags',
  'manage_experiments',
  'manage_cohorts',
  'edit_dashboards',
  'manage_issues',
  'manage_project',
  'manage_organization',
  'manage_members',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

export const isCapability = (v: unknown): v is Capability => typeof v === 'string' && (CAPABILITIES as readonly string[]).includes(v);

/** Lowest built-in role whose routes need the capability: below it, removing the capability changes nothing (the role check already refuses). */
export const CAPABILITY_MIN_ROLE: Record<Capability, Role> = {
  view_replays: 'viewer',
  view_personal_data: 'viewer',
  export_data: 'viewer',
  manage_flags: 'member',
  manage_experiments: 'member',
  manage_cohorts: 'member',
  edit_dashboards: 'member',
  manage_issues: 'member',
  manage_project: 'admin',
  manage_organization: 'admin',
  manage_members: 'admin',
};

/**
 * Never kept by a custom role. A member who manages members could invite a second account of their own with a built-in role, or
 * give one to a colleague, and so get back everything their custom role took away. Member management stays with owners and with
 * admins who have no custom role.
 */
export const ALWAYS_REMOVED: readonly Capability[] = ['manage_members'];

/** Roles a custom role can be based on. Owner is never one: owners always keep full access. */
export const CUSTOM_ROLE_BASES = ['viewer', 'member', 'admin'] as const satisfies readonly Role[];

/** What a custom role takes away from the member it is assigned to (on the organization, or on one project). */
export interface Restriction {
  roleId: string;
  name: string;
  baseRole: Role;
  removed: Capability[];
  /** The custom role could not be read (commercial edition absent): the strictest fallback applies, see {@link strictFallback}. */
  inactive?: boolean;
}

/**
 * Without the commercial edition nothing can read a custom role, yet the member was given one to take access away. Falling back to
 * the built-in base role would quietly give it back, so the member acts as a viewer without any capability until an admin assigns a
 * built-in role (Organization > Members shows who is in this state).
 */
export const strictFallback = (roleId: string): Restriction => ({
  roleId, name: 'Custom role (unavailable)', baseRole: 'viewer', removed: [...CAPABILITIES], inactive: true,
});

/** The set a stored role applies: what it lists, plus the capabilities a custom role can never keep. */
export const normalizeRemoved = (removed: readonly string[]): Capability[] =>
  CAPABILITIES.filter((c) => ALWAYS_REMOVED.includes(c) || removed.includes(c));

/** Plain words for the 403: the dashboard shows the message as it is. */
export const CAPABILITY_LABEL: Record<Capability, string> = {
  view_replays: 'view session replays',
  view_personal_data: 'view personal data (persons, raw events)',
  export_data: 'export data',
  manage_flags: 'manage feature flags',
  manage_experiments: 'manage experiments',
  manage_cohorts: 'manage cohorts',
  edit_dashboards: 'edit dashboards and annotations',
  manage_issues: 'triage errors',
  manage_project: 'manage project settings and API keys',
  manage_organization: 'manage organization settings',
  manage_members: 'manage members and roles',
};

/** What part of a request needed the capability, when the route itself does not (a breakdown in an analysis, a filter on a person). */
export interface CapabilityDetail {
  /** Stable code the dashboard can branch on, e.g. `breakdown`, `property_filter`. */
  reason: string;
  /** Plain words appended to the message. */
  text: string;
}

const whose = (viaApiKey: boolean) => (viaApiKey ? 'This API key acts for a member whose role' : 'Your role');

/** Refusal text for a member whose custom role cannot be read (see {@link strictFallback}): its stand-in name means nothing to them. */
export const inactiveRoleMessage = (viaApiKey = false) =>
  `${whose(viaApiKey)} is a custom role that cannot be applied on this server (commercial edition not loaded): access is read-only and limited until an admin assigns a built-in role`;

function capabilityMessage(capability: Capability, restriction: Restriction, viaApiKey: boolean, detail?: CapabilityDetail): string {
  if (restriction.inactive) return inactiveRoleMessage(viaApiKey);
  const why = detail ? `: ${detail.text}` : '';
  return `${whose(viaApiKey)} "${restriction.name}" does not allow you to ${CAPABILITY_LABEL[capability]}${why}`;
}

/** 403 with a stable body: the dashboard reads `error`, `capability` (and `reason` when set), and shows `message`. */
export class CapabilityRequiredException extends ForbiddenException {
  constructor(readonly capability: Capability, restriction: Restriction, viaApiKey = false, readonly detail?: CapabilityDetail) {
    const message = capabilityMessage(capability, restriction, viaApiKey, detail);
    super({ statusCode: 403, error: 'capability_required', capability, ...(detail ? { reason: detail.reason } : {}), message });
  }
}

/** Which capabilities a route needs, from its @Capability() entries: `write` entries count only for routes that change something. */
export interface CapabilityRule { capability: Capability; on: 'all' | 'write' }
export const neededCapabilities = (rules: readonly CapabilityRule[] | undefined, isWrite: boolean): Capability[] =>
  [...new Set((rules ?? []).filter((r) => r.on === 'all' || isWrite).map((r) => r.capability))];

/** The first capability among `needed` that the restriction removed, if any. */
export const missingCapability = (needed: readonly Capability[], r: Restriction | null | undefined): Capability | undefined =>
  r ? needed.find((c) => r.removed.includes(c)) : undefined;
