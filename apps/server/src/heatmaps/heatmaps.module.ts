import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { HeatmapsController } from './heatmaps.controller.js';
import { HeatmapsService } from './heatmaps.service.js';

@Module({ imports: [AnalyticsModule], controllers: [HeatmapsController], providers: [HeatmapsService], exports: [HeatmapsService] })
export class HeatmapsModule {}
