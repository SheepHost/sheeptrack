import { Global, Module } from '@nestjs/common';
import { AuditService } from './audit.service.js';
import { GeoService } from './geo.service.js';
import { MailerService } from './mailer.service.js';
import { MetricsService } from './metrics.service.js';
import { PartitionsService } from './partitions.service.js';
import { PrismaService } from './prisma.service.js';
import { S3Service } from './s3.service.js';
import { UsageService } from './usage.service.js';

const services = [PrismaService, S3Service, AuditService, UsageService, GeoService, MailerService, MetricsService];

/** Shared infrastructure, injectable everywhere without imports. */
@Global()
@Module({ providers: [...services, PartitionsService], exports: services })
export class CoreModule {}
