import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller.js';
import { AnalyticsService } from './analytics.service.js';
import { EventStore } from './event-store.js';
import { PgEventStore } from './pg-event-store.js';

/** Swap `useClass` for a ClickHouse store to move analytics off PostgreSQL. */
@Module({
  controllers: [AnalyticsController],
  providers: [{ provide: EventStore, useClass: PgEventStore }, AnalyticsService],
  exports: [EventStore, AnalyticsService],
})
export class AnalyticsModule {}
