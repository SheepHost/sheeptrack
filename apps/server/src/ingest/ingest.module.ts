import { Module } from '@nestjs/common';
import { CohortsModule } from '../cohorts/cohorts.module.js';
import { IngestController } from './ingest.controller.js';
import { IngestService } from './ingest.service.js';

@Module({ imports: [CohortsModule], controllers: [IngestController], providers: [IngestService], exports: [IngestService] })
export class IngestModule {}
