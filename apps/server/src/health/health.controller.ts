import { Controller, Get, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import { Public } from '../auth/decorators.js';
import { MetricsService } from '../core/metrics.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';

/** NFR-12: /healthz (process), /readyz (database + S3), /metrics (Prometheus). */
@ApiExcludeController()
@Public()
@Controller()
export class HealthController {
  constructor(private readonly prisma: PrismaService, private readonly s3: S3Service, private readonly metrics: MetricsService) {}

  @Get('healthz')
  healthz() {
    return { status: 'ok' };
  }

  @Get('readyz')
  async readyz(@Res({ passthrough: true }) res: Response) {
    const [db, s3] = await Promise.all([this.prisma.$queryRaw`SELECT 1`.then(() => true, () => false), this.s3.ready()]);
    res.status(db && s3 ? 200 : 503);
    return { db, s3 };
  }

  @Get('metrics')
  async prom(@Res() res: Response) {
    res.setHeader('Content-Type', this.metrics.registry.contentType);
    res.send(await this.metrics.registry.metrics());
  }
}
