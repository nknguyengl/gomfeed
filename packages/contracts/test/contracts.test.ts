import { describe, expect, expectTypeOf, it } from 'vitest';
import { ERROR_CODES, ErrorCode, isErrorCode, MemberId, WorkspaceId } from '../src/agent.ts';

const LEGACY_CODES = [
  'NEED_SETUP',
  'NEED_LOGIN',
  'CHECKPOINT',
  'RATE_LIMITED',
  'UPSTREAM_BROKEN',
  'TIMEOUT',
  'NOT_FOUND',
  'BAD_INPUT',
  'BROWSER_OFFLINE',
  'INTERRUPTED',
];

describe('ErrorCode', () => {
  it('keeps every collector code and adds the write-path and agent codes', () => {
    expect(ERROR_CODES).toEqual(expect.arrayContaining(LEGACY_CODES));
    for (const code of ['WRITE_UNKNOWN', 'AGENT_OFFLINE', 'LEASE_EXPIRED', 'VERSION_TOO_OLD', 'FORBIDDEN', 'INTERNAL']) {
      expect(ErrorCode.parse(code)).toBe(code);
    }
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });

  it('rejects unknown codes', () => {
    expect(ErrorCode.safeParse('BOOM').success).toBe(false);
    expect(isErrorCode('AGENT_OFFLINE')).toBe(true);
    expect(isErrorCode(42)).toBe(false);
  });
});

describe('branded ids', () => {
  const uuid = '0a0a0a0a-0000-4000-8000-00000000000a';

  it('accepts a uuid and rejects anything else', () => {
    expect(WorkspaceId.parse(uuid)).toBe(uuid);
    for (const bad of ['', 'not-a-uuid', `${uuid}' or true --`, 123, null]) {
      expect(WorkspaceId.safeParse(bad).success).toBe(false);
    }
  });

  it('keeps id kinds apart at the type level', () => {
    const ws = WorkspaceId.parse(uuid);
    const member = MemberId.parse(uuid);
    expectTypeOf(ws).not.toEqualTypeOf(member);
    expectTypeOf<string>().not.toExtend<WorkspaceId>();
    expectTypeOf(ws).toExtend<string>();
  });
});
