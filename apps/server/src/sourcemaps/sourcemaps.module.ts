import { Module } from '@nestjs/common';
import { ProjectSourcemapsController, SourcemapsController } from './sourcemaps.controller.js';
import { SourcemapsService } from './sourcemaps.service.js';

@Module({ controllers: [SourcemapsController, ProjectSourcemapsController], providers: [SourcemapsService], exports: [SourcemapsService] })
export class SourcemapsModule {}
