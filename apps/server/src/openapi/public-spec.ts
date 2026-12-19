import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import type { OpenAPIObject, OperationObject, PathItemObject } from '@nestjs/swagger';
import { ALSO_SCOPES, IS_PUBLIC, MIN_ROLE, NO_TENANT, RESOURCE, SCOPE } from '../auth/decorators.js';
import { API_KEY_SCOPES } from '../auth/scopes.js';
import { config } from '../config.js';
import { RESPONSES, RESPONSE_COMPONENTS } from './responses.js';
import { SUMMARIES } from './summaries.js';

/** Stable operation id: `flagsList` for FlagsController.list. Renaming a method renames the id, which the snapshot test catches. */
export const operationId = (controller: string, method: string) => {
  const c = controller.replace(/Controller$/, '');
  return c.charAt(0).toLowerCase() + c.slice(1) + method.charAt(0).toUpperCase() + method.slice(1);
};

export interface RouteInfo { scope: string; resource?: string; also?: string[] }

/**
 * Reachable by a key but not part of the contract: MCP is documented apart, the replay-opened marker does nothing for a key, the rest is not project-scoped.
 * The e-mail report schedules (commercial module) list members' addresses and answer 403 to a key: they belong to the dashboard, not to the API.
 */
const EXCLUDED = new Set(['mcpHandle', 'mcpSettingsGet', 'sessionWorkflowView', 'scheduledReportsList', 'scheduledReportsCandidates', 'scheduledReportsCreate', 'scheduledReportsTest', 'scheduledReportsUpdate', 'scheduledReportsRemove']);
const PUBLIC_PREFIXES = ['/api/v1/projects', '/api/v1/sourcemaps'];

const HTTP = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
const VERBS: Record<number, string> = {
  [RequestMethod.GET]: 'get', [RequestMethod.POST]: 'post', [RequestMethod.PUT]: 'put', [RequestMethod.PATCH]: 'patch',
  [RequestMethod.DELETE]: 'delete', [RequestMethod.HEAD]: 'head', [RequestMethod.OPTIONS]: 'options',
};

/**
 * Operations a private API key can reach, with the scope each one needs. Reads the same metadata the AuthGuard reads
 * (@Public, @NoTenant, @MinRole, @Scope, @Resource), so the spec cannot promise a route the guard refuses.
 */
export function keyReachableRoutes(app: INestApplication): Map<string, RouteInfo> {
  const out = new Map<string, RouteInfo>();
  for (const mod of app.get(ModulesContainer).values()) {
    for (const { metatype: cls } of mod.controllers.values()) {
      if (!cls || Reflect.getMetadata(PATH_METADATA, cls) === undefined) continue;
      for (const name of Object.getOwnPropertyNames(cls.prototype)) {
        const handler = cls.prototype[name] as (...a: unknown[]) => unknown;
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const verb = VERBS[Reflect.getMetadata(METHOD_METADATA, handler) as number];
        if (!verb) continue;
        const meta = <T>(key: string): T | undefined => Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, cls);
        if (meta<boolean>(IS_PUBLIC) || meta<boolean>(NO_TENANT)) continue;
        const min = meta<string>(MIN_ROLE);
        if (min === 'admin' || min === 'owner') continue; // keys never reach admin routes
        out.set(operationId(cls.name, name), { scope: meta<string>(SCOPE) ?? (verb === 'get' || verb === 'head' ? 'read' : 'write'), resource: meta<string>(RESOURCE), also: meta<string[]>(ALSO_SCOPES) });
      }
    }
  }
  return out;
}

const ERRORS = {
  '400': 'Invalid request: the body or a parameter failed validation',
  '401': 'Missing, malformed or revoked API key',
  '403': 'The key lacks the scope this operation needs, or the project switch for it is off',
  '404': 'Unknown resource, or one that belongs to another project (never revealed)',
  '429': 'Rate limit exceeded: wait Retry-After seconds',
} as const;

const RATE_HEADERS = {
  'RateLimit-Limit': { description: 'Bucket size (burst) of the key', schema: { type: 'integer' } },
  'RateLimit-Remaining': { description: 'Requests left before the key is limited', schema: { type: 'integer' } },
  'RateLimit-Reset': { description: 'Seconds until the bucket is full again', schema: { type: 'integer' } },
};

/** Scopes accepted by an operation, narrowest first: ['flags:write', 'write']. */
export const acceptedScopes = ({ scope, resource, also = [] }: RouteInfo): string[] => [...(resource && (scope === 'read' || scope === 'write') ? [`${resource}:${scope}`, scope] : [scope]), ...also];

/**
 * The public document: only operations a key can reach, each with an operationId, a summary, the scopes it needs
 * (x-required-scopes: any of) and the shared error responses. Request bodies come from the DTOs, response bodies from ./responses.ts
 * (an operation whose controller already declares a body, as the ee/ ones do, keeps its own).
 */
export function buildPublicSpec(app: INestApplication, full: OpenAPIObject): OpenAPIObject {
  const reachable = keyReachableRoutes(app);
  const paths: Record<string, PathItemObject> = {};
  const used = new Set<string>();
  const components = withResponseComponents(full.components?.schemas ?? {});
  for (const [path, item] of Object.entries(full.paths)) {
    if (!PUBLIC_PREFIXES.some((x) => path === x || path.startsWith(`${x}/`))) continue;
    for (const verb of HTTP) {
      const op = (item as Record<string, OperationObject | undefined>)[verb];
      const route = op?.operationId && reachable.get(op.operationId);
      if (!op || !route || EXCLUDED.has(op.operationId!)) continue;
      used.add(op.operationId!);
      const summary = op.summary || SUMMARIES[op.operationId!];
      (paths[path] ??= {} as PathItemObject)[verb] = {
        ...op,
        summary,
        security: [{ apiKey: [] }],
        'x-required-scopes': acceptedScopes(route),
        responses: {
          ...Object.fromEntries(Object.entries(op.responses ?? {}).map(([code, r]) => [code, { ...withBody(op.operationId!, code, r as ResponseLike), headers: { ...RATE_HEADERS, ...(r as { headers?: object }).headers } }])),
          ...Object.fromEntries(Object.entries(ERRORS).map(([code, description]) => [code, { description, content: { 'application/json': { schema: { $ref: '#/components/schemas/ApiError' } } } }])),
        },
      } as OperationObject;
    }
  }
  const schemas = pruneSchemas(components, paths);
  const tags = [...new Set(Object.values(paths).flatMap((p) => Object.values(p as Record<string, OperationObject>).flatMap((o) => o?.tags ?? [])))].sort((a, b) => Number(a > b) - Number(a < b));
  return {
    ...full,
    openapi: full.openapi,
    info: {
      title: 'SheepTrack API',
      version: '1',
      description: [
        'Private-key API of one SheepTrack project. Authenticate with `Authorization: Bearer sk_…` (Settings > Keys).',
        'Every key is bound to one project and holds scopes: `read` / `write` for every area, or `<area>:read` / `<area>:write` for one (see `x-required-scopes` on each operation: any of them is enough).',
        `Requests are limited per key (${config.apiRate.perSecond}/s, burst ${config.apiRate.burst} by default); every answer carries RateLimit-* headers.`,
        'Compatibility: `/api/v1` only changes in ways that keep existing clients working (new routes, optional fields, new response fields). A breaking change ships as `/api/v2`, and the old route announces its end with `Deprecation` and `Sunset` headers at least 6 months ahead.',
        'Responses carry the fields listed here; new fields can appear at any time, so clients ignore the ones they do not know.',
      ].join('\n\n'),
    },
    servers: [{ url: config.publicUrl }],
    tags: tags.map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'Private API key `sk_…`' } },
      schemas: {
        ...schemas,
        ApiError: { type: 'object', required: ['statusCode', 'message'], properties: { statusCode: { type: 'integer' }, message: { oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] }, error: { type: 'string' }, retryAfter: { type: 'integer', description: 'Seconds, on 429 only' } } },
      },
    },
  };
}

type ResponseLike = { description?: string; content?: Record<string, unknown> };

/** The named response schemas, added to the ones the DTOs produced. A name clash is a bug in responses.ts, not something to merge silently. */
function withResponseComponents(dtoSchemas: Record<string, unknown>): Record<string, unknown> {
  for (const name of Object.keys(RESPONSE_COMPONENTS)) if (name in dtoSchemas) throw new Error(`OpenAPI: response schema "${name}" clashes with a DTO of the same name`);
  return { ...dtoSchemas, ...RESPONSE_COMPONENTS };
}

/** Success answers (2xx except 204) get the body declared in RESPONSES, unless the controller declared one itself. */
function withBody(id: string, code: string, r: ResponseLike): ResponseLike {
  const doc = RESPONSES[id];
  const body = code.startsWith('2') && code !== '204' && !r.content && doc;
  return {
    ...r,
    description: (body && doc.description) || r.description || (code === '204' ? 'No content' : 'Success'),
    ...(body ? { content: { [doc.contentType ?? 'application/json']: { schema: doc.schema } } } : {}),
  };
}

/** Keeps the schemas the public paths reference, directly or through other schemas. */
function pruneSchemas(all: Record<string, unknown>, paths: unknown): Record<string, unknown> {
  const keep = new Set<string>();
  const visit = (node: unknown) => {
    const text = JSON.stringify(node);
    for (const m of text.matchAll(/#\/components\/schemas\/([A-Za-z0-9_]+)/g)) {
      if (keep.has(m[1]) || !(m[1] in all)) continue;
      keep.add(m[1]);
      visit(all[m[1]]);
    }
  };
  visit(paths);
  return Object.fromEntries([...keep].sort((a, b) => Number(a > b) - Number(a < b)).map((k) => [k, all[k]]));
}

export const KNOWN_SCOPES = API_KEY_SCOPES;
