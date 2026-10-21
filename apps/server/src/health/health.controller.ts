import { Controller, Get, NotFoundException, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { config } from '../config.js';
import { Public } from '../auth/decorators.js';
import { MetricsService } from '../core/metrics.service.js';
import { PrismaService } from '../core/prisma.service.js';
import { S3Service } from '../core/s3.service.js';

/** Loopback, RFC 1918, link-local and unique-local addresses (also IPv4-mapped IPv6). */
export function isPrivateAddress(addr: string | undefined): boolean {
  const a = (addr ?? '').replace(/^::ffff:/i, '').toLowerCase();
  if (isIP(a) === 4) {
    const [x, y] = a.split('.').map(Number);
    return x === 127 || x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  return a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

/**
 * /metrics access: with METRICS_TOKEN, `Authorization: Bearer <token>` is required. Without it, only direct connections
 * from the internal network (private socket address AND no proxy header: traffic that went through Traefik carries X-Forwarded-For).
 */
export function metricsAllowed(req: Pick<Request, 'headers' | 'socket'>, token = config.metricsToken): 'ok' | 'denied' | 'hidden' {
  if (token) {
    const given = Buffer.from(req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '');
    const want = Buffer.from(token);
    return given.length === want.length && timingSafeEqual(given, want) ? 'ok' : 'denied';
  }
  const proxied = ['x-forwarded-for', 'forwarded', 'x-real-ip'].some((h) => req.headers[h] !== undefined);
  return !proxied && isPrivateAddress(req.socket.remoteAddress) ? 'ok' : 'hidden';
}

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
  async prom(@Req() req: Request, @Res() res: Response) {
    const access = metricsAllowed(req);
    if (access === 'denied') throw new UnauthorizedException();
    if (access === 'hidden') throw new NotFoundException();
    res.setHeader('Content-Type', this.metrics.registry.contentType);
    res.send(await this.metrics.registry.metrics());
  }
}
