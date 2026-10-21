import { Module } from '@nestjs/common';
import { GdprController } from './gdpr.controller.js';
import { GdprService } from './gdpr.service.js';
import { ReconcileService } from './reconcile.service.js';

@Module({ controllers: [GdprController], providers: [GdprService, ReconcileService], exports: [ReconcileService] })
export class GdprModule {}
