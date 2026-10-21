import { Module } from '@nestjs/common';
import { RetentionModule } from '../retention/retention.module.js';
import { ProjectsController } from './projects.controller.js';

@Module({ imports: [RetentionModule], controllers: [ProjectsController] })
export class ProjectsModule {}
