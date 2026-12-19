// E2E harness: boots the real app (real Postgres + S3 from .env, migrations already applied by `pnpm test:e2e`).
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import type { NestExpressApplication } from '@nestjs/platform-express';

process.env.TENANCY_MODE = 'multi';
process.env.SIGNUP_ENABLED = 'true';
process.env.LOG_LEVEL ??= 'warn';
// Assigned, not defaulted: CI copies .env.example (SIGNUP_RATE_PER_HOUR=5), which would otherwise win. The sign-up limit test sets its own value.
process.env.SIGNUP_RATE_PER_HOUR = '100000';
// Assigned for the same reason as above (.env.example says true). Tests that exercise verification set it to 'true' before start().
process.env.REQUIRE_EMAIL_VERIFICATION = 'false';
// Sweeps send hundreds of requests with one API key: out of the way here, api-keys.e2e.ts sets its own low limit.
process.env.API_RATE_PER_SECOND = '100000';
process.env.API_RATE_BURST = '100000';
process.env.API_UPLOAD_RATE_PER_SECOND = '100000';
process.env.API_UPLOAD_RATE_BURST = '100000';

export interface Harness { app: NestExpressApplication; base: string; owner: pg.Client; close(): Promise<void> }

export async function start(extra: Parameters<typeof import('../app.js').createApp>[0] = []): Promise<Harness> {
  const { createApp } = await import('../app.js');
  const app = await createApp(extra);
  await app.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
  // Owner connection (bypasses RLS) to inspect what really landed in the tables.
  const owner = new pg.Client({ connectionString: process.env.DATABASE_MIGRATE_URL });
  await owner.connect();
  return { app, base, owner, close: async () => { await owner.end(); await app.close(); } };
}

/**
 * Test double for the hosted offer: every organization behaves as a subscriber of every module, or of `only` (the others are refused).
 * The e2e harness has neither a licence nor Stripe, so without this a premium route answers 402. Billing's real answers are tested in billing.e2e.ts.
 */
/**
 * A new project starts with the default consent banner published. Tests of the SDK side that need "no banner" (the server then trusts
 * the client's consent claim) drop it right after creation, before anything is ingested (the config is cached 30 s).
 */
export const dropConsent = (h: Harness, ...projectIds: string[]) => h.owner.query('DELETE FROM consent_configs WHERE project_id = ANY($1::uuid[])', [projectIds]);

export async function grantModules(h: Harness, only?: (orgId: string, key: string) => boolean): Promise<void> {
  const { MODULE_GATE } = await import('../modules/gate.js');
  const gate = h.app.get<{ subscription: unknown }>(MODULE_GATE);
  // Only the gate's source is replaced: quotas and project limits (EntitlementsService.hosted) keep their real behaviour.
  gate.subscription = { hosted: true, hasModule: async (orgId: string, key: string) => only?.(orgId, key) ?? true };
}

/** True when the commercial edition, with its SSO module, is loaded by the app (the app and this call read the same environment). */
export async function ssoLoaded(): Promise<boolean> {
  return editionProvides('sso');
}

/** True when the commercial edition is loaded and ships the code of module `key`. */
export async function editionProvides(key: string): Promise<boolean> {
  const { loadEdition } = await import('../modules/ee-loader.js');
  return !!(await loadEdition()).edition?.provides?.includes(key);
}

/** Cookie-jar client that echoes the CSRF cookie like the dashboard does. */
export class Client {
  cookies = new Map<string, string>();
  constructor(readonly base: string, readonly headers: Record<string, string> = {}) {}

  async req(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; json: any; text: string; headers: Headers }> {
    const h: Record<string, string> = { ...this.headers, ...extra };
    if (this.cookies.size) h.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const csrf = this.cookies.get('st_csrf');
    if (csrf) h['x-csrf-token'] = csrf;
    if (body !== undefined && !(body instanceof Uint8Array)) h['content-type'] ??= 'application/json';
    const res = await fetch(this.base + path, { method, headers: h, redirect: 'manual', body: body === undefined ? undefined : body instanceof Uint8Array ? body : JSON.stringify(body) });
    for (const c of res.headers.getSetCookie()) {
      const [kv] = c.split(';');
      const i = kv.indexOf('=');
      const v = kv.slice(i + 1);
      if (v) this.cookies.set(kv.slice(0, i), v); else this.cookies.delete(kv.slice(0, i));
    }
    const text = await res.text();
    let json: any;
    try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    return { status: res.status, json, text, headers: res.headers };
  }
}

export async function signup(base: string, label: string) {
  const c = new Client(base);
  const email = `${label}-${randomUUID()}@e2e.test`;
  const r = await c.req('POST', '/api/v1/auth/signup', { email, password: 'correct horse battery', organizationName: `${label}-org-${randomUUID()}` });
  if (r.status !== 201) throw new Error(`signup ${r.status} ${r.text}`);
  return { client: c, email, userId: r.json.user.id as string, orgId: r.json.currentOrganizationId as string };
}

export const uuid7 = () => {
  const u = randomUUID().split('');
  const ts = Date.now().toString(16).padStart(12, '0');
  for (let i = 0; i < 8; i++) u[i] = ts[i];
  for (let i = 0; i < 4; i++) u[9 + i] = ts[8 + i];
  u[14] = '7';
  return u.join('');
};
