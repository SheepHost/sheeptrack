import { Module } from '@nestjs/common';
import { AnalyticsModule } from '@sheeptrack/server/analytics/analytics.module.js';
import { AlertsController } from './alerts.controller.js';
import { AlertNotifier } from './alerts.notify.js';
import { AlertsService } from './alerts.service.js';

@Module({ imports: [AnalyticsModule], controllers: [AlertsController], providers: [AlertsService, AlertNotifier], exports: [AlertsService] })
export class AlertsModule {}
