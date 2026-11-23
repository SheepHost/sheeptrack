import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { AnnotationsController, DashboardsController } from './dashboards.controller.js';
import { DashboardsService } from './dashboards.service.js';

@Module({ imports: [AnalyticsModule], controllers: [DashboardsController, AnnotationsController], providers: [DashboardsService], exports: [DashboardsService] })
export class DashboardsModule {}
