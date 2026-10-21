import { Module } from '@nestjs/common';
import { BackupService } from './backup.service.js';
import { MeteringService } from './metering.service.js';
import { PurgeService } from './purge.service.js';
import { RetentionService } from './retention.service.js';

@Module({ providers: [PurgeService, RetentionService, BackupService, MeteringService], exports: [PurgeService, RetentionService, BackupService, MeteringService] })
export class RetentionModule {}
