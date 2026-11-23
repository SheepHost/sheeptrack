import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { from, lastValueFrom, Observable } from 'rxjs';
import { config } from '../config.js';
import { limiter } from '../core/limit.js';
import { TooManyRequestsException } from '../core/too-many-requests.js';

/** Uploads waiting for a slot beyond this are refused (the slots stay busy, the waiting ones hold a connection but no buffer). */
export const MAX_WAITING = 256;

/**
 * Bounds the source map uploads in flight on the instance: the file is buffered in memory (up to the 50 MB cap) before the
 * handler runs, so the token bucket alone (admissions per second) does not bound memory. Must run before FileInterceptor.
 * The others wait their turn, which suits a CLI that uploads a few files at a time and does not retry on 429.
 */
@Injectable()
export class UploadGate implements NestInterceptor {
  private readonly slot = limiter(config.sourcemapUploadConcurrency);
  private waiting = 0;
  private active = 0;

  intercept(_ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (this.active >= config.sourcemapUploadConcurrency && this.waiting >= MAX_WAITING) throw new TooManyRequestsException(5, 'Too many source map uploads in progress: retry shortly');
    this.waiting++;
    return from(this.slot(async () => {
      this.waiting--;
      this.active++;
      try { return await lastValueFrom(next.handle(), { defaultValue: undefined }); } finally { this.active--; }
    }));
  }
}
