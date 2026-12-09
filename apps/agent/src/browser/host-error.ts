// Failures of the command host itself (no Chrome, profile busy), shaped like the commands' own errors:
// a `code` the agent reads (`SC_<ErrorCode>`), an optional hint and the exit status the host ends with.
import type { ErrorCode } from '@gomfeed/contracts/agent';

/** Exit statuses shared with the agent's runner: 66 no rows, 75 retry later, 77 login, 78 setup. */
export const EXIT = { GENERIC: 1, EMPTY: 66, TEMPFAIL: 75, NOPERM: 77, CONFIG: 78 } as const;

export class HostError extends Error {
  readonly code: string;
  readonly hint: string | undefined;
  readonly exitCode: number;
  constructor(code: ErrorCode, message: string, exitCode: number, hint?: string) {
    super(message);
    this.name = 'HostError';
    this.code = `SC_${code}`;
    this.hint = hint;
    this.exitCode = exitCode;
  }
}
