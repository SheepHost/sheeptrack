import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { CohortsController } from './cohorts.controller.js';
import { CohortsService } from './cohorts.service.js';

/** Exports CohortsService.flagContext / isMember for server-side flag evaluation. */
@Module({ imports: [AnalyticsModule], controllers: [CohortsController], providers: [CohortsService], exports: [CohortsService] })
export class CohortsModule {}
