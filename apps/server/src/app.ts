import 'reflect-metadata';
import type { DynamicModule, Type } from '@nestjs/common';
import { ModulesContainer, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Logger as PinoLogger } from 'nestjs-pino';
import { Logger } from '@nestjs/common';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIMITS } from '@sheeptrack/protocol';
import { AppModule } from './app.module.js';
import { config, secureCookies } from './config.js';
import { jsonBody } from './cohorts/member-list-body.js';
import { TenantContext } from './core/tenant-context.js';
import { buildPublicSpec, operationId } from './openapi/public-spec.js';
import { frontOffice } from './front-office.js';
import { securityHeaders } from './core/security-headers.js';
import { loadEdition } from './modules/ee-loader.js';
import { CUSTOM_HOSTS, type CustomHosts, customHostMiddleware } from './modules/custom-hosts.js';

// BigInt columns (bytes, counts) serialize as numbers in JSON responses.
(BigInt.prototype as unknown as { toJSON(): number }).toJSON = function (this: bigint) { return Number(this); };

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const PLAYER_CSP = `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' http: https:; img-src * data: blob:; font-src * data:; base-uri 'none'; form-action 'none'; frame-src 'self'; frame-ancestors ${new URL(config.publicUrl).origin}`;

function dashboardDir(): string | undefined {
  if (config.dashboardDir) return config.dashboardDir;
  const dist = join(repoRoot, 'apps/dashboard/dist');
  if (!existsSync(dist)) return undefined;
  if (existsSync(join(dist, 'index.html'))) return dist; // outputPath.browser = ''
  const app = readdirSync(dist).find((d) => existsSync(join(dist, d, 'browser', 'index.html')));
  return app && join(dist, app, 'browser');
}

/** SDK calls come from any site: answer CORS for every Origin here; the origin itself is checked per project key. */
function ingestCors(req: Request, res: Response, next: NextFunction) {
  const origin = req.headers.origin;
  if (origin) {
    // nosemgrep: javascript.express.security.cors-misconfiguration.cors-misconfiguration -- public ingest endpoint by design: no cookies/credentials (no Allow-Credentials), the origin is validated per project key in the ingest service
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Seq, X-App-Id, If-None-Match');
    res.setHeader('Access-Control-Expose-Headers', 'ETag, Retry-After');
    res.setHeader('Access-Control-Max-Age', '86400');
  }
  if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
  next();
}

/**
 * The script tag loads replay.js, consent.js and fingerprint.js with dynamic import(), which browsers fetch in CORS mode:
 * without this header a site loading the SDK from the instance never records replays. Public files, no credentials.
 * CORP covers sites that set Cross-Origin-Embedder-Policy and load the main file with a plain <script>.
 */
function sdkCors(_req: Request, res: Response, next: NextFunction) {
  // nosemgrep: javascript.express.security.cors-misconfiguration.cors-misconfiguration -- public static SDK files, same bytes for every site, no cookies or credentials
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  next();
}

/**
 * SCIM provisioning (/scim/v2, module `scim` of the commercial edition): identity providers send `application/scim+json` (Entra) or no
 * type at all, which the plain JSON parser would leave unparsed. Parsed whatever the type; a body that is not JSON gets an error in the
 * SCIM format (RFC 7644 §3.12), which the identity provider shows to its administrator.
 */
const scimJsonParser = express.json({ type: () => true, limit: '1mb' });
function scimJson(req: Request, res: Response, next: NextFunction) {
  scimJsonParser(req, res, (err?: unknown) => {
    if (!err) return next();
    const status = (err as { status?: number }).status === 413 ? 413 : 400;
    res.status(status).type('application/scim+json').json({
      schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), ...(status === 400 ? { scimType: 'invalidSyntax' } : {}),
      detail: status === 413 ? 'The request body is larger than 1 MB' : 'The request body is not valid JSON',
    });
  });
}

/**
 * A provider that only the commercial edition registers, or undefined. Not app.get(): on a missing provider it logs and ends the process
 * (Nest's abortOnError) before any catch, so a server without ee/ would not start.
 */
function optional<T>(app: NestExpressApplication, token: symbol): T | undefined {
  for (const m of app.get(ModulesContainer).values()) {
    const found = m.providers.get(token);
    if (found) return found.instance as T;
  }
  return undefined;
}

/** `extra`: modules added after the commercial edition (tests plug a fake billing source this way). */
export async function createApp(extra: ReadonlyArray<Type | DynamicModule> = []): Promise<NestExpressApplication> {
  const { edition, report } = await loadEdition();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register([...(edition?.modules ?? []), ...extra]), { bodyParser: false, bufferLogs: true });
  app.useLogger(app.get(PinoLogger));
  for (const r of report) new Logger('Edition')[r.level](r.message);
  app.set('trust proxy', config.trustProxy); // X-Forwarded-For only from TRUST_PROXY
  app.disable('x-powered-by');
  // CSP (no embedding, no plugins, no <base>), nosniff, referrer and permissions policies, HSTS on https. /player replaces the CSP below so the dashboard can embed it.
  app.use(securityHeaders({ https: secureCookies }));
  // Customer tracking domains (module custom_domain, provided by ee/): before anything else, so such a host only ever reaches ingestion and the SDK.
  const customHosts = optional<CustomHosts>(app, CUSTOM_HOSTS);
  if (customHosts) {
    const own = [new URL(config.publicUrl).hostname, config.customDomain.cnameTarget, ...(config.playerOrigin ? [new URL(config.playerOrigin).hostname] : [])];
    app.use(customHostMiddleware(customHosts, own));
  }
  app.use('/i/v1', ingestCors, express.raw({ type: () => true, limit: LIMITS.replayChunkBytes }));
  app.use('/api/v1/billing/webhook', express.raw({ type: () => true, limit: '1mb' })); // signature covers the exact bytes
  app.use('/api/v1/github/webhook', express.raw({ type: () => true, limit: '1mb' })); // same: HMAC over the raw body, JSON or form-encoded
  app.use('/scim', scimJson);
  app.use(jsonBody('1mb'));
  app.use(cookieParser());
  // After the body parsers, which can lose the async context.
  app.use((_req: Request, _res: Response, next: NextFunction) => TenantContext.run(next));

  const player = config.playerDir ?? join(repoRoot, 'packages/player/dist');
  if (existsSync(player)) {
    app.use('/player', (_req: Request, res: Response, next: NextFunction) => { res.setHeader('Content-Security-Policy', PLAYER_CSP); next(); }, express.static(player));
  }
  const sdk = config.sdkDir ?? join(repoRoot, 'packages/sdk-web/dist');
  app.use('/sdk', sdkCors); // on misses too, so a site sees the 404 instead of a CORS error
  if (existsSync(sdk)) app.use('/sdk', express.static(sdk, { maxAge: '1h' }));
  // Before the dashboard: the site takes `/` from signed-out visitors and owns /fr, /en, /_next, /_site.
  if (config.frontOffice) app.use(frontOffice(config.siteDir, { skipHost: config.playerOrigin && new URL(config.playerOrigin).hostname, publicUrl: config.publicUrl }));
  const dash = dashboardDir();
  if (dash) {
    app.use(express.static(dash, { index: false }));
    const skip = /^\/(api|i|player|sdk|mcp|scim)(\/|$)|^\/(healthz|readyz|metrics|llms\.txt)$/;
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (req.method !== 'GET' || skip.test(req.path) || !req.accepts('html')) return next();
      res.sendFile('index.html', { root: dash }); // with a root, a dot folder above it (an install under ~/.local, say) does not turn into a 404
    });
  }

  const full = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('SheepTrack API').setVersion('1').build(), { operationIdFactory: operationId });
  // Only what a private key can reach is published (docs/api.md): the rest of /api/v1 serves the dashboard and may change.
  const doc = buildPublicSpec(app, full);
  app.use('/api/v1/openapi.json', (req: Request, res: Response, next: NextFunction) => (req.method === 'GET' ? res.json(doc) : next()));
  SwaggerModule.setup('api/docs', app, doc, { jsonDocumentUrl: 'api/docs-json' });

  app.enableShutdownHooks();
  return app;
}
