import { Module } from '@nestjs/common';
import { SourcemapsController } from './sourcemaps.controller.js';

@Module({ controllers: [SourcemapsController] })
export class SourcemapsModule {}
