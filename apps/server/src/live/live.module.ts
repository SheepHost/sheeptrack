import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { LiveController } from './live.controller.js';

@Module({ imports: [AnalyticsModule], controllers: [LiveController] })
export class LiveModule {}
