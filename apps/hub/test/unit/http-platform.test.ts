import { BadRequestException, InternalServerErrorException, ServiceUnavailableException } from '@nestjs/common';
import { APIError } from 'better-auth/api';
import type { NextFunction, Request, Response } from 'express';
import { describe, expect, it, vi } from 'vitest';
import { hasPermissionName, permissionsOf, primaryRole } from '../../src/modules/identity/access-control.ts';
import { csrfGuard } from '../../src/platform/nest/csrf.ts';
import { codeForStatus, HubHttpError, mapError } from '../../src/platform/nest/error-filter.ts';

const ORIGIN = 'https://hub.example.com';

function run(method: string, headers: Record<string, string>) {
  const res = { status: vi.fn(), json: vi.fn() };
  res.status.mockReturnValue(res);
  const next = vi.fn();
  csrfGuard([ORIGIN])({ method, headers } as unknown as Request, res as unknown as Response, next as NextFunction);
  return { passed: next.mock.calls.length === 1, status: res.status.mock.calls[0]?.[0] as number | undefined };
}

const json = { cookie: 's=1', origin: ORIGIN, 'content-type': 'application/json', 'content-length': '2' };

describe('csrfGuard', () => {
  it('passes a same-origin JSON write with a cookie', () => {
    expect(run('POST', json).passed).toBe(true);
  });

  it.each([
    ['a foreign origin', { ...json, origin: 'https://evil.test' }],
    ['no origin', { cookie: 's=1', 'content-type': 'application/json', 'content-length': '2' }],
    ['Sec-Fetch-Site: cross-site', { ...json, 'sec-fetch-site': 'cross-site' }],
    ['a text/plain body', { ...json, 'content-type': 'text/plain' }],
    ['a form body', { ...json, 'content-type': 'application/x-www-form-urlencoded' }],
    ['a chunked body without a type', { cookie: 's=1', origin: ORIGIN, 'transfer-encoding': 'chunked' }],
  ])('refuses %s', (_label, headers) => {
    expect(run('POST', headers)).toEqual({ passed: false, status: 403 });
  });

  it('passes a same-origin write without a body or content type', () => {
    expect(run('POST', { cookie: 's=1', origin: ORIGIN }).passed).toBe(true);
    expect(run('DELETE', { cookie: 's=1', origin: ORIGIN, 'content-length': '0' }).passed).toBe(true);
  });

  it('passes safe methods and cookieless requests', () => {
    expect(run('GET', { cookie: 's=1', origin: 'https://evil.test' }).passed).toBe(true);
    expect(run('POST', { origin: 'https://evil.test', 'content-type': 'text/plain' }).passed).toBe(true);
  });

  it('needs at least one trusted origin', () => {
    expect(() => csrfGuard([])).toThrow(TypeError);
  });
});

describe('mapError', () => {
  it('keeps the status and code of a HubHttpError', () => {
    expect(mapError(new HubHttpError(404, 'NOT_FOUND', 'No limits'))).toEqual({ status: 404, code: 'NOT_FOUND', message: 'No limits' });
  });

  it('maps validation failures to 400 BAD_INPUT', () => {
    expect(mapError(new BadRequestException(['name too long', 'bad tz']))).toEqual({
      status: 400,
      code: 'BAD_INPUT',
      message: 'name too long; bad tz',
    });
  });

  it('keeps the status and code of a better-auth APIError', () => {
    const err = new APIError('TOO_MANY_REQUESTS', { code: 'RATE_LIMITED', message: 'Too many invitations today' });
    expect(mapError(err)).toEqual({ status: 429, code: 'RATE_LIMITED', message: 'Too many invitations today' });
    expect(mapError(new APIError('BAD_REQUEST', { code: 'SOMETHING_ELSE', message: 'Nope' }))).toMatchObject({ status: 400, code: 'BAD_INPUT' });
  });

  it('answers a list read that hit statement_timeout with 503 BUSY, also when wrapped', () => {
    const cancelled = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
    expect(mapError(cancelled)).toMatchObject({ status: 503, code: 'BUSY' });
    expect(mapError(new Error('Failed query', { cause: cancelled }))).toMatchObject({ status: 503, code: 'BUSY' });
    expect(mapError(Object.assign(new Error('other'), { code: '23505' }))).toMatchObject({ status: 500 });
  });

  it('answers a pool timeout with 503 BUSY', () => {
    expect(mapError(new Error('timeout exceeded when trying to connect'))).toMatchObject({ status: 503, code: 'BUSY' });
  });

  it('hides the details of every other 5xx and of unknown errors', () => {
    expect(mapError(new InternalServerErrorException('password=hunter2'))).toEqual({ status: 500, code: 'INTERNAL', message: 'Internal error' });
    expect(mapError(new Error('relation "secrets" does not exist'))).toEqual({ status: 500, code: 'INTERNAL', message: 'Internal error' });
    expect(mapError(new ServiceUnavailableException('Shutting down'))).toEqual({ status: 503, code: 'BUSY', message: 'Shutting down' });
  });

  it.each([
    [401, 'NEED_LOGIN'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'BAD_INPUT'],
    [429, 'RATE_LIMITED'],
    [503, 'BUSY'],
    [502, 'INTERNAL'],
  ])('derives the code of status %i', (status, code) => {
    expect(codeForStatus(status)).toBe(code);
  });
});

describe('permission names', () => {
  it('checks resource:action names against the stored role', () => {
    expect(hasPermissionName('admin', 'audit:read')).toBe(true);
    expect(hasPermissionName('operator', 'audit:read')).toBe(false);
    expect(hasPermissionName('viewer', 'workspace:read')).toBe(true);
  });

  it('denies unknown names and roles', () => {
    expect(hasPermissionName('owner', 'nope:read')).toBe(false);
    expect(hasPermissionName('owner', 'audit')).toBe(false);
    expect(hasPermissionName('root', 'workspace:read')).toBe(false);
  });

  it('lists the permissions of a role as names', () => {
    expect(permissionsOf('owner')).toEqual(expect.arrayContaining(['organization:delete', 'audit:read', 'workspace:read']));
    expect(permissionsOf('viewer')).not.toContain('organization:update');
    expect(permissionsOf('root')).toEqual([]);
  });

  it('picks the strongest of several stored roles', () => {
    expect(primaryRole('viewer,admin')).toBe('admin');
    expect(primaryRole('operator')).toBe('operator');
    expect(primaryRole('root')).toBeNull();
  });
});
