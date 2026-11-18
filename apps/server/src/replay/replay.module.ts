import { Module } from '@nestjs/common';
import { PlaylistsController, SessionWorkflowController } from './replay-workflow.controller.js';
import { ReplayWorkflowService } from './replay-workflow.service.js';
import { ReplayController } from './replay.controller.js';
import { ReplayService } from './replay.service.js';

@Module({ controllers: [ReplayController, SessionWorkflowController, PlaylistsController], providers: [ReplayService, ReplayWorkflowService], exports: [ReplayService] })
export class ReplayModule {}
