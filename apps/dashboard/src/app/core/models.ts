// Hand-written until the OpenAPI client (/api/docs-json) is wired. Shapes follow docs/cdc.txt section "API".
export type Role = 'owner' | 'admin' | 'member' | 'viewer';
export interface User { id: string; email: string; name?: string | null; totp_enabled?: boolean }
export interface Organization { id: string; name: string; role?: Role; plan?: string }
export interface Project {
  id: string; organization_id: string; name: string; public_key: string;
  allowed_origins: string[]; timezone?: string; created_at?: string;
}
export interface LoginResult { user?: User; requires_2fa?: boolean }
export interface NewProject { organization_id: string; name: string; allowed_origins: string[] }
