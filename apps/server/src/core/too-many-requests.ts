import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';

/** 429 with a Retry-After header (seconds); the SDKs back off on it. */
export class TooManyRequestsException extends HttpException {
  constructor(readonly retryAfter: number, message = 'Too many requests') {
    super({ statusCode: 429, message, retryAfter }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

@Catch(TooManyRequestsException)
export class TooManyRequestsFilter implements ExceptionFilter {
  catch(e: TooManyRequestsException, host: ArgumentsHost) {
    host.switchToHttp().getResponse<Response>().status(429).setHeader('Retry-After', String(e.retryAfter)).json(e.getResponse());
  }
}
