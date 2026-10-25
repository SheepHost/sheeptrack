// Hand-written from /api/docs-json (Prisma entities are returned as-is, hence camelCase).
export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export interface User { id: string; email: string; name?: string | null; totpEnabled?: boolean }
export interface Organization { id: string; name: string; role?: Role }
/** GET /me, POST /auth/login|signup, POST /me/switch-org. */
export interface Me { user: User; organizations: Organization[]; currentOrganizationId: string | null; tenancyMode: 'single' | 'multi' }
export interface AuthConfig { signupAllowed: boolean; oidcEnabled: boolean; tenancyMode: 'single' | 'multi'; playerOrigin?: string | null }
export interface ReplaySettings { enabled?: boolean; mask?: { all_inputs?: boolean; block_selector?: string; text_selector?: string }; wifi_only?: boolean }
export interface Project {
  id: string; organizationId: string; name: string; publicKey: string;
  allowedOrigins: string[]; allowedAppIds: string[]; timezone: string; environmentDefault: 'prod' | 'dev';
  eventSampleRate: number; sessionSampleRate: number; replaySampleRate: number;
  retentionEventsDays: number; retentionReplayDays: number; replayQuotaMonth: number | null;
  settings: { replay?: ReplaySettings } & Record<string, unknown>; createdAt?: string;
}
export type ProjectPatch = Partial<Omit<Project, 'id' | 'organizationId' | 'publicKey' | 'createdAt'>>;
export interface NewProject { name: string; allowedOrigins?: string[] }
