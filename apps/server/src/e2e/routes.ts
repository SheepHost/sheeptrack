// E2E helpers: every route of the running app with the metadata the global guard reads, and the guard's own decision for a caller,
// evaluated in-process (the handler never runs, so a sweep can cover destructive routes without touching anything).
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RequestMethod, type HttpException } from '@nestjs/common';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { neededCapabilities, type Capability, type CapabilityRule } from '../auth/capabilities.js';
import { AuthGuard } from '../auth/auth.guard.js';
import { AuthService } from '../auth/auth.service.js';
import { CAPABILITY, IS_PUBLIC, MIN_ROLE, NO_CAPABILITY, NO_TENANT, OPERATOR, SCOPE } from '../auth/decorators.js';
import { Restrictions } from '../auth/restrictions.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { TenantContext } from '../core/tenant-context.js';
import type { Role } from '../generated/prisma/enums.js';
import type { Client, Harness } from './harness.js';

const VERBS: Record<number, string> = {
  [RequestMethod.GET]: 'GET', [RequestMethod.POST]: 'POST', [RequestMethod.PUT]: 'PUT', [RequestMethod.PATCH]: 'PATCH', [RequestMethod.DELETE]: 'DELETE',
};

export interface RouteEntry {
  method: string;
  /** Express path, `:param` style, with a leading slash. */
  path: string;
  cls: Function;
  handler: Function;
  minRole: Role;
  /** Changes something, as the guard counts it for capabilities (not GET/HEAD, not a POST query declared @Scope('read')). */
  write: boolean;
  capabilities: Capability[];
  /** Marked @NoCapability(): needs none on purpose. */
  noCapability: boolean;
}

const join = (...parts: string[]) => '/' + parts.flatMap((p) => p.split('/')).filter(Boolean).join('/');

/** Routes bound to an organization (neither @Public, @NoTenant nor @Operator), with what the guard asks of the caller. */
export function tenantRoutes(h: Harness): RouteEntry[] {
  const out: RouteEntry[] = [];
  const seen = new Set<Function>();
  for (const mod of h.app.get(ModulesContainer).values()) {
    for (const { metatype: cls } of mod.controllers.values()) {
      if (!cls || seen.has(cls) || Reflect.getMetadata(PATH_METADATA, cls) === undefined) continue;
      seen.add(cls);
      const prefix = String(Reflect.getMetadata(PATH_METADATA, cls));
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = cls.prototype[name] as Function;
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const method = VERBS[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        if (!method) continue;
        const meta = <T>(key: string): T | undefined => Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, cls);
        if (meta<boolean>(IS_PUBLIC) || meta<boolean>(NO_TENANT) || meta<boolean>(OPERATOR)) continue;
        const read = method === 'GET';
        const write = !read && meta<string>(SCOPE) !== 'read';
        const rules = [...((Reflect.getMetadata(CAPABILITY, handler) as CapabilityRule[] | undefined) ?? []), ...((Reflect.getMetadata(CAPABILITY, cls) as CapabilityRule[] | undefined) ?? [])];
        const path = join(prefix, String(Reflect.getMetadata(PATH_METADATA, handler) ?? ''));
        out.push({
          method, path, cls, handler, minRole: meta<Role>(MIN_ROLE) ?? (read ? 'viewer' : 'member'), write, capabilities: neededCapabilities(rules, write),
          noCapability: Reflect.getMetadata(NO_CAPABILITY, handler) === true,
        });
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/** One snapshot line per route: method, path, lowest role, and the capabilities it needs (`[none]` when marked @NoCapability). */
export const snapshotLine = (r: RouteEntry) =>
  `${r.method} ${r.path} ${r.minRole}${r.capabilities.length ? ` [${r.capabilities.join(' ')}]` : r.noCapability ? ' [none]' : ' [UNCLASSIFIED]'}`;

/**
 * Tenant routes nobody classified: no capability and no @NoCapability() marker (a new route lets a restricted member through by
 * default), or both (the marker says "none" while the route needs one). The sweeps fail on any.
 */
export const unclassifiedRoutes = (routes: readonly RouteEntry[]): string[] =>
  routes.filter((r) => (r.capabilities.length === 0) !== r.noCapability).map((r) => `${r.method} ${r.path} (${r.cls.name}.${r.handler.name}): ${r.noCapability ? '@NoCapability() on a route that needs a capability' : 'add @Capability(...) or @NoCapability()'}`);

export const fillPath = (path: string, values: Record<string, string>) => path.replace(/:(\w+)/g, (_, k: string) => values[k] ?? '00000000-0000-4000-8000-000000000000');

export type GuardDecision = { ok: true } | { ok: false; status: number; body: { error?: string; capability?: string; message?: string } };

/**
 * What the real AuthGuard decides for `client` (session cookies, or an `authorization` header) on `route`, without running the route.
 * Same code as a real request: authentication, CSRF, tenant resolution, role, API key scope and capabilities.
 */
export function guardFor(h: Harness) {
  const get = <T>(t: abstract new (...a: never[]) => T) => h.app.get(t as never, { strict: false }) as T;
  const guard = new AuthGuard(get(Reflector), get(AuthService), get(PrismaService), get(Restrictions));
  return async (client: Client, route: RouteEntry, values: Record<string, string>): Promise<GuardDecision> => {
    const params = Object.fromEntries([...route.path.matchAll(/:(\w+)/g)].map(([, k]) => [k, values[k] ?? '00000000-0000-4000-8000-000000000000']));
    const req = {
      method: route.method, params, cookies: Object.fromEntries(client.cookies),
      headers: { ...client.headers, ...(client.cookies.get('st_csrf') ? { 'x-csrf-token': client.cookies.get('st_csrf') } : {}) },
    };
    const ctx = {
      getType: () => 'http', getHandler: () => route.handler, getClass: () => route.cls,
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ setHeader() {} }) }),
    };
    try {
      await TenantContext.run(() => guard.canActivate(ctx as never));
      return { ok: true };
    } catch (e) {
      const ex = e as HttpException;
      if (typeof ex.getStatus !== 'function') throw e;
      const body = ex.getResponse();
      return { ok: false, status: ex.getStatus(), body: typeof body === 'string' ? { message: body } : (body as GuardDecision & object) as never };
    }
  };
}
