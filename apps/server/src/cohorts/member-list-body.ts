import { type CallHandler, type ExecutionContext, Injectable, type NestInterceptor, BadRequestException } from '@nestjs/common';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { Observable } from 'rxjs';
import { UNSTORABLE_TEXT, hasUnstorableText } from '../core/text.js';

/**
 * A static cohort takes up to 100,000 ids or 10 million characters of CSV (see dto.ts), far over the 1 MB of the other JSON routes. The two
 * routes that take such a list are left out of the global parser and read their body here, after the guards: a caller who is not signed in,
 * or whose role may not write cohorts, is refused before a large body is read.
 */
export const MEMBER_LIST_LIMIT = '12mb';
const parse = express.json({ limit: MEMBER_LIST_LIMIT });

/** POST /api/v1/projects/:id/cohorts and PUT /api/v1/projects/:id/cohorts/:cohort/members (paths match like Express: any case, a trailing slash allowed). */
export const takesMemberList = (method: string, path: string): boolean =>
  (method === 'POST' && /^\/api\/v1\/projects\/[^/]+\/cohorts\/?$/i.test(path)) || (method === 'PUT' && /^\/api\/v1\/projects\/[^/]+\/cohorts\/[^/]+\/members\/?$/i.test(path));

/** The global JSON parser, except on the routes above. */
export const jsonBody = (limit: string) => {
  const json = express.json({ limit });
  return (req: Request, res: Response, next: NextFunction): void => { if (takesMemberList(req.method, req.path)) next(); else json(req, res, next); };
};

/** Reads the body once the guards let the request in; the validation pipe runs after it. */
@Injectable()
export class MemberListBody implements NestInterceptor {
  async intercept(ctx: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
    const http = ctx.switchToHttp(), req = http.getRequest<Request>();
    await new Promise<void>((done, fail) => { parse(req, http.getResponse<Response>(), (e?: unknown) => { if (e) fail(e as Error); else done(); }); });
    if (hasUnstorableText(req.body)) throw new BadRequestException(UNSTORABLE_TEXT); // the global check ran before the body was read
    return next.handle();
  }
}
