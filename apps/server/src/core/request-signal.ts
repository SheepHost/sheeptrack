import { AsyncLocalStorage } from 'node:async_hooks';
import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Response } from 'express';
import { Observable } from 'rxjs';

const als = new AsyncLocalStorage<AbortSignal>();

/** Aborted when the client closes the connection before the response is complete. Read with `RequestSignal.get()`. */
export const RequestSignal = {
  get: (): AbortSignal | undefined => als.getStore(),
  run: <T>(signal: AbortSignal, fn: () => T): T => als.run(signal, fn),
};

/** Makes the request's abort signal available to the handler (and the queries it starts) through `RequestSignal`. */
@Injectable()
export class RequestSignalInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    const res = ctx.switchToHttp().getResponse<Response>();
    return new Observable((sub) => {
      const ac = new AbortController();
      const onClose = () => { if (!res.writableFinished) ac.abort(); };
      res.once('close', onClose);
      const inner = RequestSignal.run(ac.signal, () => next.handle().subscribe(sub));
      return () => { res.off('close', onClose); inner.unsubscribe(); };
    });
  }
}
