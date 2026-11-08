import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { ExperimentsModule } from '../experiments/experiments.module.js';
import { FlagsModule } from '../flags/flags.module.js';
import { IngestModule } from '../ingest/ingest.module.js';
import { IssuesModule } from '../issues/issues.module.js';
import { McpController, McpSettingsController } from './mcp.controller.js';

@Module({ imports: [AnalyticsModule, ExperimentsModule, FlagsModule, IngestModule, IssuesModule], controllers: [McpController, McpSettingsController] })
export class McpModule {}
