import { Module } from '@nestjs/common';
import { GdprController } from './gdpr.controller.js';

@Module({ controllers: [GdprController] })
export class GdprModule {}
