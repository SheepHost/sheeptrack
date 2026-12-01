import { Module } from '@nestjs/common';
import { IngestModule } from '../ingest/ingest.module.js';
import { RetentionModule } from '../retention/retention.module.js';
import { ProjectsController } from './projects.controller.js';

@Module({ imports: [RetentionModule, IngestModule], controllers: [ProjectsController] })
export class ProjectsModule {}
