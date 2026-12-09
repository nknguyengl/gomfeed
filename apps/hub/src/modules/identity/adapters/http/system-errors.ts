import type { ErrorCode } from '@gomfeed/contracts';

import { HubHttpError } from '../../../../platform/nest/error-filter.ts';
import type { SystemErrorKind } from '../../system-admin.ts';

const HTTP: Record<SystemErrorKind, { status: number; code: ErrorCode }> = {
  not_found: { status: 404, code: 'NOT_FOUND' },
  conflict: { status: 409, code: 'CONFLICT' },
  invalid: { status: 400, code: 'BAD_INPUT' },
};

/** CLI flags some messages name, as the field of the request body the web sends instead. */
const CLI_FLAGS: Record<string, string> = { '--move-to': 'moveTo' };

function kindOf(err: unknown): SystemErrorKind | undefined {
  if (!(err instanceof Error) || !('kind' in err)) return undefined;
  const { kind } = err as { kind: unknown };
  return kind === 'not_found' || kind === 'conflict' || kind === 'invalid' ? kind : undefined;
}

function webMessage(message: string): string {
  return message.replace(/--[a-z][a-z-]*/g, (flag) => CLI_FLAGS[flag] ?? flag);
}

/**
 * A system admin error as the back office's HTTP answer, by the `kind` its throw site set; anything
 * without one (a TypeError, a ZodError, a store failure) is left to the error filter as a 500.
 */
export function systemHttpError(err: unknown): unknown {
  const kind = kindOf(err);
  if (!kind) return err;
  const { status, code } = HTTP[kind];
  return new HubHttpError(status, code, webMessage((err as Error).message));
}

/** Awaits `work`, answering a system admin error with its HTTP status. */
export async function answerSystem<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    throw systemHttpError(err);
  }
}
