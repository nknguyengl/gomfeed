import { describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import { HubHttpError } from '../../src/platform/nest/error-filter.ts';
import { systemHttpError } from '../../src/modules/identity/adapters/http/system-errors.ts';
import {
  IndustryChangeError,
  IndustryNotPendingError,
  IndustrySourceError,
  WorkspaceNotFoundError,
  WorkspaceNotRestorableError,
} from '../../src/modules/identity/system-admin.ts';

function answer(err: unknown): { status: number; code: string; message: string } | unknown {
  const mapped = systemHttpError(err);
  if (!(mapped instanceof HubHttpError)) return mapped;
  return { status: mapped.getStatus(), code: mapped.code, message: (mapped.getResponse() as { message: string }).message };
}

describe('system admin errors over HTTP', () => {
  it('answers each kind with its status', () => {
    expect(answer(new WorkspaceNotFoundError('acme'))).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(answer(new IndustryNotPendingError('x', null))).toMatchObject({ status: 404 });
    expect(answer(new IndustryNotPendingError('x', 'approved'))).toMatchObject({ status: 409, code: 'CONFLICT' });
    expect(answer(new WorkspaceNotRestorableError('acme', 'not deleted'))).toMatchObject({ status: 409 });
    expect(answer(new IndustrySourceError('a group needs a url'))).toMatchObject({ status: 400, code: 'BAD_INPUT' });
  });

  it('leaves an error without a kind to the error filter', () => {
    const store = Object.assign(new Error('the industry was not created'), { kind: undefined });
    expect(answer(store)).toBe(store);
    const bare = new TypeError('a reason (at least 3 characters) is required');
    expect(answer(bare)).toBe(bare);
    const zod = new ZodError([]);
    expect(answer(zod)).toBe(zod);
  });

  it('names the body field where the CLI message names a flag', () => {
    expect(answer(new IndustryChangeError('--move-to names the industry being retired', 'invalid'))).toEqual({
      status: 400,
      code: 'BAD_INPUT',
      message: 'moveTo names the industry being retired',
    });
  });
});
