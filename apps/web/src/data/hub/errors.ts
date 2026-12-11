import { type ErrorCode, isErrorCode } from '@gomfeed/contracts';

/** A call the hub answered with an error, or one that never reached it (`status` 0, `BUSY`). */
export class HubError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  /**
   * False when the hub itself did not say what went wrong: no answer at all, or a status without
   * the hub's `{ error }` body, as a proxy or gateway gives when it stops waiting.
   */
  readonly answered: boolean;

  constructor(status: number, code: ErrorCode, message: string, answered = true, options?: ErrorOptions) {
    super(message, options);
    this.name = 'HubError';
    this.status = status;
    this.code = code;
    this.answered = answered;
  }
}

export const isHubError = (error: unknown, code?: ErrorCode): error is HubError =>
  error instanceof HubError && (!code || error.code === code);

/** The hub's code of a failed call, or undefined for a failure that is not a `HubError`. */
export function errorCodeOf(error: unknown): ErrorCode | undefined {
  return error instanceof HubError ? error.code : undefined;
}

/** Code for an answer that carries no hub error body (better-auth, proxies, crashes). */
export function codeForStatus(status: number, code?: unknown): ErrorCode {
  if (isErrorCode(code)) return code;
  if (status === 401) return 'NEED_LOGIN';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 400 || status === 422) return 'BAD_INPUT';
  if (status === 429) return 'RATE_LIMITED';
  if (status === 503) return 'BUSY';
  return 'INTERNAL';
}
