import type { RevenueSetting } from './api-analytics';
// Hand-written from /api/docs-json (Prisma entities are returned as-is, hence camelCase).
export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export interface User { id: string; email: string; name?: string | null; /** Language of the e-mails the product sends (alerts...); null until the dashboard sent its own. Absent on older servers. */ language?: 'fr' | 'en' | null; totpEnabled?: boolean; /** False for an SSO-only account (absent on older servers: treated as true). */ hasPassword?: boolean; /** An identity of a provider (SSO) is linked to the account. */ oidcLinked?: boolean; /** Provider of the linked identity when it has a name of its own. */ oidcProvider?: 'google' | null; /** Unused backup codes; only present while TOTP is on. */ backupCodesRemaining?: number }
/** What a custom role (module custom_roles) can take away from its base role. Mirrors apps/server/src/auth/capabilities.ts. */
export const CAPABILITIES = [
  'view_replays', 'view_personal_data', 'export_data', 'manage_flags', 'manage_experiments', 'manage_cohorts', 'edit_dashboards', 'manage_issues',
  'manage_project', 'manage_organization', 'manage_members',
] as const;
export type Capability = (typeof CAPABILITIES)[number];
/** Lowest built-in role whose screens need the capability. */
export const CAPABILITY_MIN_ROLE: Record<Capability, Role> = {
  view_replays: 'viewer', view_personal_data: 'viewer', export_data: 'viewer',
  manage_flags: 'member', manage_experiments: 'member', manage_cohorts: 'member', edit_dashboards: 'member', manage_issues: 'member',
  manage_project: 'admin', manage_organization: 'admin', manage_members: 'admin',
};
/**
 * The custom role that applies to the signed-in user (on the organization, or on one project); null = none. `inactive`: the server cannot
 * read the role (commercial edition absent), so it applies the strictest fallback (viewer without any capability).
 */
export interface RoleRestriction { id: string; name: string; baseRole: Exclude<Role, 'owner'>; removed: Capability[]; inactive: boolean; capabilities?: Capability[] }
/**
 * Whether a role, narrowed by a custom role, holds a capability (the server decides; this only hides and explains). An unknown role
 * (lists still loading) holds nothing: a page must not ask for replays before it knows the custom role allows them.
 */
export const holds = (role: Role | undefined, r: RoleRestriction | null | undefined, cap: Capability): boolean =>
  !!role && ROLE_RANK[role] >= ROLE_RANK[CAPABILITY_MIN_ROLE[cap]] && !r?.removed.includes(cap);
export interface Organization { id: string; name: string; role?: Role; /** Absent on older servers and when no custom role applies. */ restriction?: RoleRestriction | null }
/** GET /me, POST /auth/login|signup, POST /me/switch-org. */
export interface Me { user: User; organizations: Organization[]; currentOrganizationId: string | null; tenancyMode: 'single' | 'multi';
  /** Instance operator (server decision: OPERATOR_EMAILS + verified e-mail, never during a support session). Absent on older servers. */
  isOperator?: boolean }
/** POST /auth/signup when e-mail verification is required: the account exists but no session is issued until the link is used. */
export interface VerificationRequired { verificationRequired: true; email: string }
export const needsVerification = (r: Me | VerificationRequired): r is VerificationRequired => 'verificationRequired' in r;
export interface AuthConfig { signupAllowed: boolean; oidcEnabled: boolean; /** The instance provider is Google: its own button and wording. Null or absent: generic SSO. */ oidcProvider?: 'google' | null; /** Some organization has its own SSO: offer it on the login page. Absent on older servers. */ orgSsoEnabled?: boolean; emailVerificationRequired?: boolean; /** False when the instance has no mail server: nothing it says it sends would arrive. Absent on older servers. */ mailConfigured?: boolean; tenancyMode: 'single' | 'multi'; playerOrigin?: string | null }
export type LogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug';
export const LOG_LEVELS: LogLevel[] = ['log', 'info', 'warn', 'error', 'debug'];
/** console: levels the web SDK captures (absent = SDK default warn+error, false = none). */
export interface ReplaySettings { enabled?: boolean; live?: boolean; mask?: { all_inputs?: boolean; block_selector?: string; text_selector?: string }; wifi_only?: boolean; console?: LogLevel[] | false; canvas?: boolean; cross_origin_iframes?: boolean; iframe_parent_origins?: string[] }
export interface Project {
  id: string; organizationId: string; name: string; publicKey: string;
  /** Rotated-out public key, still accepted until previousKeyExpiresAt (null when no overlap is running). */
  previousPublicKey?: string | null; previousKeyExpiresAt?: string | null;
  allowedOrigins: string[]; allowedAppIds: string[]; timezone: string; environmentDefault: 'prod' | 'dev';
  eventSampleRate: number; sessionSampleRate: number; replaySampleRate: number;
  retentionEventsDays: number; retentionReplayDays: number; replayQuotaMonth: number | null;
  settings: { replay?: ReplaySettings } & Record<string, unknown>; createdAt?: string;
  /** Purchase event, amount and currency; null = revenue not set up, absent on older servers. */
  revenue?: RevenueSetting | null;
  /** Effective role on this project (project override, else organization role). Absent on older servers. */
  role?: Role;
  /** Custom role that applies on this project (project assignment, else the organization's); null = none, absent on older servers. */
  restriction?: RoleRestriction | null;
  /** Linked GitHub repo (owner/repo) and its browser URL; null or absent = no GitHub control anywhere. Written only by the /github routes. */
  githubRepo?: string | null; githubRepoId?: number | null; githubHtmlUrl?: string | null; githubSourceRoot?: string; githubTagPrefix?: string;
  githubAutoIssues?: boolean; githubAutoThreshold?: number; githubAutoSince?: string | null;
  /** Paid module extended_replay: replay days kept instead of retentionReplayDays (91..730); null or absent = not set. Written only by its own route. */
  retentionReplayExtendedDays?: number | null;
}
type GithubFields = 'githubRepo' | 'githubRepoId' | 'githubHtmlUrl' | 'githubSourceRoot' | 'githubTagPrefix' | 'githubAutoIssues' | 'githubAutoThreshold' | 'githubAutoSince';
/** PATCH /projects/:id refuses the github* columns (400): they are left out of the type so the settings form can never send them. */
export type ProjectPatch = Partial<Omit<Project, 'id' | 'organizationId' | 'publicKey' | 'previousPublicKey' | 'previousKeyExpiresAt' | 'createdAt' | 'retentionReplayExtendedDays' | GithubFields>>;
/** Repo link of a project, or null when it has none. */
export const githubOf = (p: Project | null | undefined): { repo: string; htmlUrl: string; sourceRoot: string; tagPrefix: string } | null =>
  p?.githubRepo && p.githubHtmlUrl ? { repo: p.githubRepo, htmlUrl: p.githubHtmlUrl, sourceRoot: p.githubSourceRoot ?? '', tagPrefix: p.githubTagPrefix ?? '' } : null;
export interface NewProject { name: string; allowedOrigins?: string[] }
