import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { PrismaService } from './prisma.service.js';

/** Keeps monthly events partitions 3 months ahead (the SQL function is idempotent and takes its own advisory lock). */
@Injectable()
export class PartitionsService implements OnApplicationBootstrap {
  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap() {
    return this.ensure();
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async ensure() {
    try {
      await this.prisma.$executeRaw`SELECT ensure_event_partitions(0, 3)`;
    } catch (err) {
      new Logger('PartitionsService').error(`ensure_event_partitions failed: ${(err as Error).message}`);
    }
  }
}
