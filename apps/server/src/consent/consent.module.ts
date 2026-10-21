import { Module } from '@nestjs/common';
import { IngestModule } from '../ingest/ingest.module.js';
import { ConsentController } from './consent.controller.js';
import { ConsentService } from './consent.service.js';

@Module({ imports: [IngestModule], controllers: [ConsentController], providers: [ConsentService] })
export class ConsentModule {}
