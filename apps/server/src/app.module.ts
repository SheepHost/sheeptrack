import { Module, ValidationPipe, type DynamicModule, type Type } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import type { IncomingMessage } from 'node:http';
import { config } from './config.js';
import { CoreModule } from './core/core.module.js';
import { DbErrorFilter } from './core/db-errors.filter.js';
import { redactLogArgs, redactPath } from './core/redact.js';
import { TooManyRequestsFilter } from './core/too-many-requests.js';
import { UnstorableTextInterceptor } from './core/text.js';
import { AuthModule } from './auth/auth.module.js';
import { OrgsModule } from './orgs/orgs.module.js';
import { ProjectsModule } from './projects/projects.module.js';
import { IngestModule } from './ingest/ingest.module.js';
import { HealthModule } from './health/health.module.js';
import { AnalyticsModule } from './analytics/analytics.module.js';
import { CohortsModule } from './cohorts/cohorts.module.js';
import { ExperimentsModule } from './experiments/experiments.module.js';
import { FlagsModule } from './flags/flags.module.js';
import { ConsentModule } from './consent/consent.module.js';
import { IssuesModule } from './issues/issues.module.js';
import { SourcemapsModule } from './sourcemaps/sourcemaps.module.js';
import { HeatmapsModule } from './heatmaps/heatmaps.module.js';
import { GdprModule } from './gdpr/gdpr.module.js';
import { RetentionModule } from './retention/retention.module.js';
import { DashboardsModule } from './dashboards/dashboards.module.js';
import { ShareLinksModule } from './share-links/share-links.module.js';
import { BillingModule } from './billing/billing.module.js';
import { AgentsModule } from './agents/agents.module.js';
import { ReplayModule } from './replay/replay.module.js';
import { LiveModule } from './live/live.module.js';
import { McpModule } from './mcp/mcp.module.js';
import { ModulesModule } from './modules/modules.module.js';
import { GithubModule } from './github/github.module.js';

// Feature modules own their controllers/providers: this file should not need edits when they are filled in.
@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: config.logLevel,
        // Every string of every log line goes through redactText: no emails, tokens, keys, JWTs or IPs, whoever logs them.
        hooks: { logMethod(args, method) { method.apply(this, redactLogArgs(args)); } },
        // No headers, query strings or client IPs in logs (keys, cookies, SEC-04); the share-link token in the path is masked.
        serializers: {
          req: (r: IncomingMessage & { id?: unknown }) => ({ id: r.id, method: r.method, url: redactPath(r.url) }),
          res: (r: { statusCode: number }) => ({ statusCode: r.statusCode }),
        },
        autoLogging: { ignore: (r) => r.url === '/healthz' || r.url === '/readyz' || r.url === '/metrics' },
      },
    }),
    ScheduleModule.forRoot(),
    CoreModule,
    AuthModule,
    OrgsModule,
    ProjectsModule,
    IngestModule,
    HealthModule,
    AnalyticsModule,
    CohortsModule,
    ExperimentsModule,
    FlagsModule,
    ConsentModule,
    IssuesModule,
    SourcemapsModule,
    HeatmapsModule,
    GdprModule,
    RetentionModule,
    DashboardsModule,
    ShareLinksModule,
    BillingModule,
    AgentsModule,
    ReplayModule,
    LiveModule,
    McpModule,
    ModulesModule,
    GithubModule,
  ],
  providers: [
    { provide: APP_PIPE, useValue: new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }) },
    { provide: APP_FILTER, useClass: TooManyRequestsFilter },
    { provide: APP_FILTER, useClass: DbErrorFilter },
    { provide: APP_INTERCEPTOR, useClass: UnstorableTextInterceptor },
  ],
})
export class AppModule {
  /** The core plus the modules of the commercial edition when it is installed (see modules/ee-loader.ts). */
  static register(extra: ReadonlyArray<Type | DynamicModule> = []): DynamicModule {
    return { module: AppModule, imports: [...extra] };
  }
}
