import type { ExecutionContext } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { mapError } from '../../src/platform/nest/error-filter.ts';
import { SystemAdminGuard } from '../../src/platform/nest/system-admin-guard.ts';
import type { Logger } from '../../src/platform/logger.ts';
import type { HubRequestFields, SessionInfo } from '../../src/platform/nest/tokens.ts';

const ADMIN = '0b1c6f3e-6a51-4c55-9a52-3d6e9f0d2a11';
const USER = '7e2a3b4c-1d2e-4f50-8a9b-0c1d2e3f4a5b';
const session = (userId: string): SessionInfo => ({ userId, email: `${userId}@example.test`, name: 'n', activeOrganizationId: null });

interface Setup {
  signedIn?: string | null;
  access?: (assertion: string | undefined) => Promise<boolean>;
}

function guardWith({ signedIn = ADMIN, access }: Setup = {}) {
  const warn = vi.fn();
  const resolve = vi.fn(async () => (signedIn ? session(signedIn) : null));
  const guard = new SystemAdminGuard(resolve, (id) => id === ADMIN, access ?? null, { warn } as unknown as Logger);
  return { guard, warn, resolve };
}

function contextOf(url: string, headers: Record<string, string> = {}) {
  const req = { originalUrl: url, headers: { cookie: 'session=secret-cookie', ...headers } } as unknown as HubRequestFields & { originalUrl: string };
  const context = { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  return { req, context };
}

async function outcome(guard: SystemAdminGuard, url: string, headers?: Record<string, string>) {
  try {
    return await guard.canActivate(contextOf(url, headers).context);
  } catch (err) {
    return mapError(err);
  }
}

const NOT_FOUND = { status: 404, code: 'NOT_FOUND', message: 'Not found' };

describe('SystemAdminGuard', () => {
  it('lets a listed admin through and sets the session', async () => {
    const { guard } = guardWith();
    const { req, context } = contextOf('/api/system/me?x=1');
    expect(await guard.canActivate(context)).toBe(true);
    expect(req.session?.userId).toBe(ADMIN);
  });

  it('answers 404, not 401, when signed out', async () => {
    const { guard, warn } = guardWith({ signedIn: null });
    expect(await outcome(guard, '/api/system/me')).toEqual(NOT_FOUND);
    expect(warn).toHaveBeenCalledWith({ userId: null, path: '/api/system/me', cause: 'session' }, expect.any(String));
  });

  it('answers 404 to a user outside the list and logs who without cookie values', async () => {
    const { guard, warn } = guardWith({ signedIn: USER });
    expect(await outcome(guard, '/api/system/me')).toEqual(NOT_FOUND);
    expect(warn).toHaveBeenCalledWith({ userId: USER, path: '/api/system/me', cause: 'not-admin' }, expect.any(String));
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-cookie');
  });

  it.each(['/api/System/me', '/api/SYSTEM/me', '/api/%73ystem/me', '/api/sys%74em/me', '/api/systemx/me'])(
    'answers 404 to %s before asking for the session',
    async (url) => {
      const { guard, resolve, warn } = guardWith();
      expect(await outcome(guard, url)).toEqual(NOT_FOUND);
      expect(resolve).not.toHaveBeenCalled();
      expect(warn.mock.calls[0]?.[0]).toMatchObject({ cause: 'path' });
    },
  );

  it('with Access configured, answers 404 without a valid assertion and passes with one', async () => {
    const access = vi.fn(async (assertion: string | undefined) => assertion === 'good');
    const { guard, resolve, warn } = guardWith({ access });
    expect(await outcome(guard, '/api/system/me')).toEqual(NOT_FOUND);
    expect(await outcome(guard, '/api/system/me', { 'cf-access-jwt-assertion': 'forged' })).toEqual(NOT_FOUND);
    expect(resolve).not.toHaveBeenCalled();
    expect(warn.mock.calls.map(([fields]) => fields.cause)).toEqual(['access', 'access']);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('forged');
    expect(await outcome(guard, '/api/system/me', { 'cf-access-jwt-assertion': 'good' })).toBe(true);
  });
});
