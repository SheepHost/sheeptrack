import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { IngestModule } from '../ingest/ingest.module.js';
import { RetentionModule } from '../retention/retention.module.js';
import { LegalModule } from '../legal/legal.module.js';
import { ProjectsController } from './projects.controller.js';

@Module({ imports: [AuthModule, RetentionModule, IngestModule, LegalModule], controllers: [ProjectsController] })
export class ProjectsModule {}
