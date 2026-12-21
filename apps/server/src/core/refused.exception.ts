import { HttpException } from '@nestjs/common';

/**
 * A refusal the dashboard explains in the reader's language: `error` is a stable code (like `seats_exhausted`), `message` the English
 * sentence for API clients, `details` the figures the sentence needs.
 */
export class RefusedException extends HttpException {
  constructor(status: number, code: string, message: string, details: Record<string, string | number> = {}) {
    super({ statusCode: status, error: code, message, ...details }, status);
  }
}
