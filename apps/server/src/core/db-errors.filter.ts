import { ArgumentsHost, Catch } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '../generated/prisma/client.js';
import { httpFromDbError } from './db-errors.js';

/**
 * Last line of defence for database errors that no service handled: an id that is not a UUID answers 404, a statement or transaction
 * timeout answers 503. Anything else goes to Nest's default handling (500, logged).
 */
@Catch(Prisma.PrismaClientKnownRequestError, Prisma.PrismaClientUnknownRequestError)
export class DbErrorFilter extends BaseExceptionFilter {
  override catch(e: unknown, host: ArgumentsHost) {
    super.catch(httpFromDbError(e) ?? e, host);
  }
}
