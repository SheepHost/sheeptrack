import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../analytics/analytics.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { LiveController } from './live.controller.js';

@Module({ imports: [AnalyticsModule, AuthModule], controllers: [LiveController] })
export class LiveModule {}
