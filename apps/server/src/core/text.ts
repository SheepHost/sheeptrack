// Text PostgreSQL cannot store, and the guard that turns it into a 400 before it reaches a query.
import { BadRequestException, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import type { Observable } from 'rxjs';

/**
 * A string PostgreSQL refuses: a NUL character (`text` and `jsonb` both reject it) or a lone surrogate (written as a `\udXXX`
 * escape by JSON.stringify, which `jsonb` rejects). One such value in a multi-row INSERT fails the whole statement, so callers
 * must drop or refuse it before it gets to the database.
 */
export const isStorableText = (s: string): boolean => !s.includes('\0') && s.isWellFormed();

/** Upper bound of the nodes visited: a deeply nested or huge value must not make the scan itself expensive. */
const MAX_NODES = 1_000_000;

/**
 * True when `v`, or any string nested in it (keys included), is unstorable text. Iterative: a hostile deeply nested document
 * must not overflow the stack. Beyond MAX_NODES nodes the value is reported unstorable (it cannot be a legitimate document).
 */
export function hasUnstorableText(v: unknown): boolean {
  const todo: unknown[] = [v];
  let n = 0;
  while (todo.length) {
    const x = todo.pop();
    if (++n > MAX_NODES) return true;
    if (typeof x === 'string') {
      if (!isStorableText(x)) return true;
    } else if (Array.isArray(x)) {
      for (const y of x) todo.push(y);
    } else if (typeof x === 'object' && x !== null && !Buffer.isBuffer(x)) {
      for (const [k, y] of Object.entries(x)) {
        if (!isStorableText(k)) return true;
        todo.push(y);
      }
    }
  }
  return false;
}

export const UNSTORABLE_TEXT = 'Text contains a NUL character or an unpaired surrogate, which cannot be stored';

/**
 * Global guard of the JSON API (dashboard, REST, MCP): a body or query string carrying a NUL or a lone surrogate would fail in
 * the database as a 500 on whatever route stores or compares it (property filters, names, settings...), so it is a 400 here.
 * Runs after the auth guard. The raw bodies of /i/v1 and the Stripe webhook are Buffers, skipped (ingestion has its own checks).
 */
@Injectable()
export class UnstorableTextInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() === 'http') {
      const req = ctx.switchToHttp().getRequest<Request>();
      if (hasUnstorableText(req.query) || (!Buffer.isBuffer(req.body) && hasUnstorableText(req.body))) {
        throw new BadRequestException(UNSTORABLE_TEXT);
      }
    }
    return next.handle();
  }
}
