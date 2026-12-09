import 'reflect-metadata';
import type { DynamicModule, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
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
import { config } from './config.js';
import { TenantContext } from './core/tenant-context.js';
import { buildPublicSpec, operationId } from './openapi/public-spec.js';
import { frontOffice } from './front-office.js';
import { loadEdition } from './modules/ee-loader.js';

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

/** `extra`: modules added after the commercial edition (tests plug a fake billing source this way). */
export async function createApp(extra: ReadonlyArray<Type | DynamicModule> = []): Promise<NestExpressApplication> {
  const { edition, report } = await loadEdition();
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register([...(edition?.modules ?? []), ...extra]), { bodyParser: false, bufferLogs: true });
  app.useLogger(app.get(PinoLogger));
  for (const r of report) new Logger('Edition')[r.level](r.message);
  app.set('trust proxy', config.trustProxy); // X-Forwarded-For only from TRUST_PROXY
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    // Anti-clickjacking; /player overrides the CSP below so the dashboard can embed it.
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });
  app.use('/i/v1', ingestCors, express.raw({ type: () => true, limit: LIMITS.replayChunkBytes }));
  app.use('/api/v1/billing/webhook', express.raw({ type: () => true, limit: '1mb' })); // signature covers the exact bytes
  app.use('/api/v1/github/webhook', express.raw({ type: () => true, limit: '1mb' })); // same: HMAC over the raw body, JSON or form-encoded
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  // After the body parsers, which can lose the async context.
  app.use((_req: Request, _res: Response, next: NextFunction) => TenantContext.run(next));

  const player = config.playerDir ?? join(repoRoot, 'packages/player/dist');
  if (existsSync(player)) {
    app.use('/player', (_req: Request, res: Response, next: NextFunction) => { res.setHeader('Content-Security-Policy', PLAYER_CSP); next(); }, express.static(player));
  }
  const sdk = config.sdkDir ?? join(repoRoot, 'packages/sdk-web/dist');
  if (existsSync(sdk)) app.use('/sdk', express.static(sdk, { maxAge: '1h' }));
  // Before the dashboard: the site takes `/` from signed-out visitors and owns /fr, /en, /_next, /_site.
  if (config.frontOffice) app.use(frontOffice(config.siteDir, { skipHost: config.playerOrigin && new URL(config.playerOrigin).hostname, publicUrl: config.publicUrl }));
  const dash = dashboardDir();
  if (dash) {
    app.use(express.static(dash, { index: false }));
    const skip = /^\/(api|i|player|sdk|mcp)(\/|$)|^\/(healthz|readyz|metrics|llms\.txt)$/;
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
