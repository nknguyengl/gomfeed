import { Catch, HttpException, Inject, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import { isErrorCode, type ErrorCode } from '@gomfeed/contracts';
import { isAPIError } from 'better-auth/api';
import type { Response } from 'express';
import { isPoolTimeout, isStatementTimeout } from '../db/pool.ts';
import { reportError } from '../error-reporting.ts';
import type { Logger } from '../logger.ts';
import { LOGGER } from './tokens.ts';

export interface ErrorBody {
  error: { code: ErrorCode; message: string };
}

export const errorBody = (code: ErrorCode, message: string): ErrorBody => ({ error: { code, message } });

/** Default ErrorCode for a status when the thrower gave none (e.g. a library error). */
export function codeForStatus(status: number): ErrorCode {
  if (status === 401) return 'NEED_LOGIN';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'BUSY';
  if (status >= 400 && status < 500) return 'BAD_INPUT';
  return 'INTERNAL';
}

/**
 * Error a handler throws to answer with a specific status and contracts ErrorCode. The message is
 * shown to the client, so it must never contain secrets or internal details.
 */
export class HubHttpError extends HttpException {
  constructor(
    status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super({ message }, status);
  }
}

interface Mapped {
  status: number;
  code: ErrorCode;
  message: string;
}

function messageOf(err: HttpException): string {
  const body = err.getResponse();
  const raw = typeof body === 'object' && body && 'message' in body ? (body as { message: unknown }).message : err.message;
  return Array.isArray(raw) ? raw.join('; ') : String(raw);
}

/** 503 messages are written for clients ("busy", "shutting down"); other 5xx may carry internals. */
const hidden = (status: number) => status >= 500 && status !== 503;

/** Maps any thrown value to the response; everything unknown is a 500 without details. */
export function mapError(err: unknown): Mapped {
  if (err instanceof HubHttpError) return { status: err.getStatus(), code: err.code, message: messageOf(err) };
  if (err instanceof HttpException) {
    const status = err.getStatus();
    return { status, code: codeForStatus(status), message: hidden(status) ? 'Internal error' : messageOf(err) };
  }
  if (isAPIError(err)) {
    // better-auth rejected the action: its message is meant for users; keep its status.
    const status = err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 400;
    const message = typeof err.body?.message === 'string' && err.body.message ? err.body.message : 'Request rejected';
    const code = isErrorCode(err.body?.code) ? err.body.code : codeForStatus(status);
    return { status, code, message: hidden(status) ? 'Internal error' : message };
  }
  if (isPoolTimeout(err) || isStatementTimeout(err)) return { status: 503, code: 'BUSY', message: 'The hub is busy, retry shortly' };
  return { status: 500, code: 'INTERNAL', message: 'Internal error' };
}

/**
 * Global filter: every error answers `{ error: { code, message } }`. 5xx are logged with the error,
 * reported to Sentry when that is on, and never exposed; validation pipe failures arrive as
 * BadRequestException (400 BAD_INPUT).
 */
@Catch()
export class HubErrorFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly logger: Logger) {}

  catch(err: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const { status, code, message } = mapError(err);
    if (hidden(status)) {
      this.logger.error({ err }, 'request failed');
      reportError(err);
    }
    else if (status === 503) this.logger.warn({ err }, 'request refused: busy');
    if (res.headersSent) {
      res.end();
      return;
    }
    if (status === 503) res.setHeader('retry-after', '1');
    res.status(status).json(errorBody(code, message));
  }
}
