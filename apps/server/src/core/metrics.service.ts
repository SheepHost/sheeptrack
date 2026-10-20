import { Injectable } from '@nestjs/common';
import { Counter, Registry, collectDefaultMetrics } from 'prom-client';

/** Prometheus registry. No organization labels on purpose: /metrics must not leak tenants. */
@Injectable()
export class MetricsService {
  readonly registry = new Registry();
  readonly ingestEvents = new Counter({ name: 'sheeptrack_ingest_events_total', help: 'Ingested events', labelNames: ['result'], registers: [this.registry] });
  readonly replayBytes = new Counter({ name: 'sheeptrack_replay_bytes_total', help: 'Stored replay bytes', registers: [this.registry] });

  constructor() {
    collectDefaultMetrics({ register: this.registry });
  }
}
