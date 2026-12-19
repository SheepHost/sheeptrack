import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Prisma } from '@sheeptrack/server/generated/prisma/client.js';
import { httpFromDbError } from '@sheeptrack/server/core/db-errors.js';
import { SCIM_CONTENT_TYPE, ScimError, errorBody, type HttpResponse } from './scim-protocol.js';

/**
 * Every error of the SCIM routes in the SCIM format (RFC 7644 §3.12), whatever raised it: what Okta and Entra show in their provisioning
 * logs is `detail`, and they read `status` (a string) and `scimType`. Unexpected errors are logged and answered 500 without details.
 */
@Catch()
export class ScimErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('SCIM');

  catch(e: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<HttpResponse>();
    const { status, detail, scimType, retryAfter } = this.describe(e);
    if (retryAfter) res.setHeader('Retry-After', String(retryAfter));
    res.status(status).type(SCIM_CONTENT_TYPE).send(JSON.stringify(errorBody(status, detail, scimType)));
  }

  private describe(e: unknown): ScimFailure {
    if (e instanceof ScimError) return { status: e.scimStatus, detail: e.detail, scimType: e.scimType, retryAfter: e.retryAfter };
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // Two identical creations at the same moment: the unique index decides, the second one is a duplicate like any other.
      return { status: 409, detail: 'This resource already exists (same userName, displayName or e-mail)', scimType: 'uniqueness' };
    }
    const http = e instanceof HttpException ? e : httpFromDbError(e);
    if (http) return fromHttp(http);
    this.log.error(e instanceof Error ? e.stack ?? e.message : String(e));
    return { status: 500, detail: 'Internal error' };
  }
}

interface ScimFailure { status: number; detail: string; scimType?: NonNullable<ScimError['scimType']>; retryAfter?: number }

/** A Nest HTTP error (or a database error mapped to one): its status, its message and its Retry-After. */
function fromHttp(http: HttpException): ScimFailure {
  const body = http.getResponse();
  if (typeof body === 'string') return { status: http.getStatus(), detail: body };
  const b = body as { message?: unknown; retryAfter?: number } | null;
  return { status: http.getStatus(), detail: messageText(b?.message ?? http.message), retryAfter: b?.retryAfter };
}

/** A message as text. Validation errors carry a list of messages: they are joined with commas, as String() does. */
function messageText(m: unknown): string {
  if (typeof m === 'string') return m;
  if (Array.isArray(m)) return m.map((x) => messageText(x ?? '')).join(',');
  if (m !== null && typeof m === 'object') return JSON.stringify(m);
  return String(m);
}
