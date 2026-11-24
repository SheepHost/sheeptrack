import { Controller, Get, Headers, HttpCode, Param, PayloadTooLargeException, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { LIMITS } from '@sheeptrack/protocol';
import { Public } from '../auth/decorators.js';
import { inflate, isObject, parseBatch, parseJson } from './ingest.lib.js';
import { IngestService, type Admission } from './ingest.service.js';

/** Bodies of /i/v1 arrive as raw Buffers (express.raw in app.ts): gzip is detected by magic bytes, any content-type. */
const raw = (req: Request): Buffer => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
const MAX_JSON = 2 * LIMITS.eventBatchBytes;

/**
 * Reads a JSON body for the key-carrying POSTs. The key usually sits inside the body (and the body's key wins over `?key=`),
 * so the body is inflated before anyone is admitted: that part is bounded (compressed size checked first, inflated size capped
 * at MAX_JSON) and runs off the event loop, under the per-IP limit of throttleIp. What is held back until
 * the caller is admitted (proven key and its budget, or the anonymous budget) is the synchronous JSON.parse.
 */
async function readJson(ingest: IngestService, req: Request, queryKey: unknown): Promise<{ body: unknown; adm: Admission }> {
  if (raw(req).length > LIMITS.eventBatchBytes) throw new PayloadTooLargeException();
  const buf = await inflate(raw(req), MAX_JSON);
  const adm = await ingest.admitBody(req, queryKey, buf);
  return { body: parseJson(buf), adm };
}

/** Public ingestion API (CDC "API d'ingestion"): write-only public key, origin check, rate limits. */
@ApiExcludeController()
@Public()
@Controller('i/v1')
export class IngestController {
  constructor(private readonly ingest: IngestService) {}

  @Post('events')
  @HttpCode(202)
  async events(@Req() req: Request, @Query('key') key?: string) {
    this.ingest.throttleIp(req); // before any decompression or parsing: the per-key limits need a valid key
    const { body, adm } = await readJson(this.ingest, req, key);
    const batch = parseBatch(body);
    const p = await this.ingest.gate(req, batch.apiKey ?? key, true, adm);
    return this.ingest.ingestEvents(p, batch, req);
  }

  @Post('replay/:sessionId/chunks')
  @HttpCode(202)
  async chunks(@Req() req: Request, @Param('sessionId') sessionId: string, @Query('key') key?: string, @Query('seq') seq?: string, @Headers('x-seq') xSeq?: string) {
    this.ingest.throttleIp(req);
    const p = await this.ingest.gate(req, key);
    return this.ingest.ingestReplay(p, 'dom', sessionId, xSeq ?? seq, raw(req));
  }

  @Post('replay/:sessionId/frames')
  @HttpCode(202)
  async frames(@Req() req: Request, @Param('sessionId') sessionId: string, @Query('key') key?: string, @Query('seq') seq?: string, @Headers('x-seq') xSeq?: string) {
    this.ingest.throttleIp(req);
    const p = await this.ingest.gate(req, key);
    return this.ingest.ingestReplay(p, 'frames', sessionId, xSeq ?? seq, raw(req));
  }

  @Post('consent')
  @HttpCode(202)
  async consent(@Req() req: Request, @Query('key') key?: string) {
    this.ingest.throttleIp(req);
    const { body, adm } = await readJson(this.ingest, req, key);
    const p = await this.ingest.gate(req, isObject(body) ? body.api_key ?? key : key, true, adm);
    return this.ingest.recordConsent(p, body, req.ip);
  }

  /** Installation check: key, origin, consent, first event; each failed check carries its fix (for coding agents). */
  @Get('doctor')
  async doctor(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query('key') key?: string, @Query('origin') origin?: string) {
    res.setHeader('Cache-Control', 'no-store');
    return this.ingest.doctor(req, key, origin?.slice(0, 200));
  }

  @Get('config')
  async config(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Query('key') key?: string) {
    this.ingest.throttleIp(req);
    const p = await this.ingest.gate(req, key, false);
    res.setHeader('Cache-Control', 'public, max-age=30');
    return this.ingest.remoteConfig(p);
  }

  @Get('flags/definitions')
  async definitions(@Req() req: Request, @Res() res: Response, @Query('key') key?: string, @Query('env') env?: string) {
    this.ingest.throttleIp(req);
    const p = await this.ingest.gate(req, key, false);
    const set = await this.ingest.flagSet(p, env === 'dev' ? 'dev' : env === 'prod' ? 'prod' : p.environmentDefault);
    res.setHeader('ETag', set.etag);
    res.setHeader('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === set.etag) return res.status(304).end();
    res.json({ flags: set.pub, etag: set.etag });
  }

  @Post('flags')
  @HttpCode(200)
  async flags(@Req() req: Request, @Query('key') key?: string) {
    this.ingest.throttleIp(req);
    const { body, adm } = await readJson(this.ingest, req, key);
    const p = await this.ingest.gate(req, isObject(body) ? body.api_key ?? key : key, true, adm);
    return this.ingest.evaluateFlags(p, body, req.ip);
  }
}
