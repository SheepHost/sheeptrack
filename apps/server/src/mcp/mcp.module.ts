import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { CohortsModule } from '../cohorts/cohorts.module.js';
import { DashboardsModule } from '../dashboards/dashboards.module.js';
import { ExperimentsModule } from '../experiments/experiments.module.js';
import { HeatmapsModule } from '../heatmaps/heatmaps.module.js';
import { FlagsModule } from '../flags/flags.module.js';
import { IngestModule } from '../ingest/ingest.module.js';
import { IssuesModule } from '../issues/issues.module.js';
import { McpController, McpSettingsController } from './mcp.controller.js';

@Module({ imports: [AnalyticsModule, CohortsModule, DashboardsModule, ExperimentsModule, FlagsModule, HeatmapsModule, IngestModule, IssuesModule], controllers: [McpController, McpSettingsController] })
export class McpModule {}
