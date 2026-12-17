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
    let status = 500, detail = 'Internal error', scimType: ScimError['scimType'];
    if (e instanceof ScimError) {
      ({ scimStatus: status, detail, scimType } = e);
      if (e.retryAfter) res.setHeader('Retry-After', String(e.retryAfter));
    } else if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      // Two identical creations at the same moment: the unique index decides, the second one is a duplicate like any other.
      status = 409; detail = 'This resource already exists (same userName, displayName or e-mail)'; scimType = 'uniqueness';
    } else {
      const http = e instanceof HttpException ? e : httpFromDbError(e);
      if (http) {
        status = http.getStatus();
        const body = http.getResponse();
        detail = typeof body === 'string' ? body : String((body as { message?: unknown }).message ?? http.message);
        const retry = (body as { retryAfter?: number })?.retryAfter;
        if (retry) res.setHeader('Retry-After', String(retry));
      } else this.log.error(e instanceof Error ? e.stack ?? e.message : String(e));
    }
    res.status(status).type(SCIM_CONTENT_TYPE).send(JSON.stringify(errorBody(status, detail, scimType)));
  }
}
