import { Module } from '@nestjs/common';
import { AnalyticsModule } from '@sheeptrack/server/analytics/analytics.module.js';
import { AuthModule } from '@sheeptrack/server/auth/auth.module.js';
import { ConfirmController } from './confirm.controller.js';
import { ScheduledReportsController } from './scheduled-reports.controller.js';
import { ScheduledReportsService } from './scheduled-reports.service.js';
import { UnsubscribeController } from './unsubscribe.controller.js';

/** `scheduled_reports`: dashboards sent by e-mail on a weekly or monthly schedule. The tables live in the core schema. */
@Module({ imports: [AnalyticsModule, AuthModule], controllers: [ScheduledReportsController, UnsubscribeController, ConfirmController], providers: [ScheduledReportsService], exports: [ScheduledReportsService] })
export class ScheduledReportsModule {}
