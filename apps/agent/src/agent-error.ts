import type { ErrorCode } from '@gomfeed/contracts/agent';

/** A failure with a code from the shared taxonomy; the CLI prints `CODE: message`. */
export class AgentError extends Error {
  readonly code: ErrorCode;
  readonly hint: string | undefined;
  constructor(code: ErrorCode, message: string, hint?: string) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
    this.hint = hint;
  }
}

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * A write that provably never reached the submit (wrong account, post gone, already commented, refused by
 * the site before accepting it). Reported as `failed`, never retried: the hub decides what happens next.
 * Every other failure of a started write is `unknown`.
 */
export class NotPostedError extends AgentError {
  constructor(code: ErrorCode, message: string, hint?: string) {
    super(code, message, hint);
    this.name = 'NotPostedError';
  }
}
