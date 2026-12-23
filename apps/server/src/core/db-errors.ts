import { HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';

type Driver = { code?: string; meta?: { driverAdapterError?: { cause?: { code?: string; originalCode?: string } } } };
/** SQLSTATE of the underlying PostgreSQL error (raw queries report it as `code`, the model API as `originalCode`). */
const sqlstate = (e: unknown): string | undefined => {
  const cause = (e as Driver | null)?.meta?.driverAdapterError?.cause;
  return cause?.code ?? cause?.originalCode;
};

/** SQLSTATE 57014 (query_canceled): the statement timeout, or a cancel sent when the client left. */
export const isStatementTimeout = (e: unknown): boolean => sqlstate(e) === '57014';

/** Prisma P2028: the interactive transaction ran past its timeout (or was closed under the query). */
export const isTransactionTimeout = (e: unknown): boolean => (e as Driver | null)?.code === 'P2028';

/** A text that is not a UUID reached a uuid column: PostgreSQL's 22P02 (Prisma reports it as P2007 in the model API, P2010 in raw queries) or Prisma's own P2023. */
export const isInvalidUuid = (e: unknown): boolean => {
  if ((e as Driver | null)?.code === 'P2023') return true;
  return sqlstate(e) === '22P02' && /type uuid/i.test(String((e as Error | null)?.message ?? ''));
};

/** Only the report and list queries set a statement timeout: there, a smaller request helps. */
export const TIMEOUT_MESSAGE = 'The query took too long: narrow the period or the filters, then try again';
/** A transaction timeout can hit any request, a sign-up included. */
export const SLOW_DATABASE_MESSAGE = 'The database took too long to answer. Try again in a moment; for a report, a shorter period or fewer filters helps';

/** The HTTP answer for a database error the caller can do something about, or undefined for any other error. */
export function httpFromDbError(e: unknown): HttpException | undefined {
  if (isInvalidUuid(e)) return new NotFoundException();
  if (isStatementTimeout(e)) return new ServiceUnavailableException(TIMEOUT_MESSAGE);
  if (isTransactionTimeout(e)) return new ServiceUnavailableException(SLOW_DATABASE_MESSAGE);
  return undefined;
}
