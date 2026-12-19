import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { from, lastValueFrom, Observable } from 'rxjs';
import { config } from '../config.js';
import { limiter } from '../core/limit.js';
import { TenantContext } from '../core/tenant-context.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';

/** Uploads waiting for a slot beyond this are refused (the waiting ones hold a connection but no buffer). */
export const MAX_WAITING = 256;
/** Of which one key may fill at most this many (not counting its running uploads), so it cannot take the whole queue. */
export const MAX_WAITING_PER_KEY = 32;

export interface GateLimits {
  /** Uploads handled at once on the instance. */
  concurrency: number;
  /** Of which at most this many for one API key: a single tenant cannot hold the whole pool. */
  perKey: number;
  /** The body read is cut after this long, so a client sending it byte by byte cannot keep a slot. Covers the read only: once the file is parsed, the S3 write and the database calls run to their end (the slot is held until then, never released early). */
  timeoutMs: number;
}

/**
 * Bounds the source map uploads in flight: the file is buffered in memory (up to the 50 MB cap) before the handler runs, so the
 * token bucket alone (admissions per second) does not bound memory. Must run before FileInterceptor. Others wait their turn,
 * which suits a CLI that uploads a few files at a time and does not retry on 429.
 */
@Injectable()
export class UploadGate implements NestInterceptor {
  private limits!: GateLimits;
  private slot!: ReturnType<typeof limiter>;
  private readonly perKey = new Map<string, { run: ReturnType<typeof limiter>; users: number; running: number }>();
  private waiting = 0;

  constructor() {
    this.configure({ concurrency: config.sourcemapUpload.concurrency, perKey: config.sourcemapUpload.perKey, timeoutMs: config.sourcemapUpload.timeoutMs });
  }

  configure(limits: GateLimits) {
    this.limits = limits;
    this.slot = limiter(limits.concurrency);
  }

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const refuse = () => new TooManyRequestsException(5, 'Too many source map uploads in progress: retry shortly');
    if (this.waiting >= MAX_WAITING) throw refuse();
    const req = ctx.switchToHttp().getRequest<Request>();
    const id = TenantContext.get().principal?.id ?? 'anonymous';
    let entry = this.perKey.get(id);
    // Waiting = admitted and not running yet, whether held back by the key's own cap or by a saturated global pool.
    if (entry && entry.users - entry.running >= MAX_WAITING_PER_KEY) throw refuse();
    if (!entry) this.perKey.set(id, (entry = { run: limiter(this.limits.perKey), users: 0, running: 0 }));
    const mine = entry;
    mine.users++;
    this.waiting++;
    const run = mine.run(() => this.slot(async () => {
      this.waiting--;
      // The client gave up while it waited: do not read a dead body. A body already read in full (a JSON request, not multipart) is
      // destroyed too once consumed: that one still goes to the handler, which answers it, instead of an empty 201.
      if (req.destroyed && !req.readableEnded) return undefined;
      mine.running++;
      // Armed for the body read only: the timer is disarmed as soon as the request stream has ended (multer consumed every byte),
      // so the S3 write and the database calls that follow run to their end. Aborting the read makes multer fail; the slot is freed below.
      const timer = setTimeout(() => req.destroy?.(), this.limits.timeoutMs);
      const disarm = () => clearTimeout(timer);
      if (req.readableEnded) disarm(); else req.once?.('end', disarm);
      try { return await lastValueFrom(next.handle(), { defaultValue: undefined }); } finally { disarm(); req.off?.('end', disarm); mine.running--; }
    }));
    return from(run.finally(() => { if (--mine.users === 0) this.perKey.delete(id); }));
  }
}
