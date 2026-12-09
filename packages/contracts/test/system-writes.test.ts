import { describe, expect, it } from 'vitest';
import {
  AddIndustrySourceBody,
  ConfirmedBody,
  RetireIndustryBody,
  SYSTEM_REASON_MAX,
} from '../src/index.ts';

const ok = { reason: 'support ticket 12' };
const id = '0a0a0a0a-0000-4000-8000-00000000000a';

describe('system write bodies', () => {
  it('needs a reason of 3 to SYSTEM_REASON_MAX characters and nothing else', () => {
    expect(ConfirmedBody.safeParse(ok).success).toBe(true);
    expect(ConfirmedBody.safeParse({ ...ok, reason: ' ab ' }).success).toBe(false);
    expect(ConfirmedBody.safeParse({ ...ok, reason: 'x'.repeat(SYSTEM_REASON_MAX) }).success).toBe(true);
    expect(ConfirmedBody.safeParse({ ...ok, reason: 'x'.repeat(SYSTEM_REASON_MAX + 1) }).success).toBe(false);
    expect(ConfirmedBody.safeParse({}).success).toBe(false);
    expect(ConfirmedBody.safeParse({ ...ok, password: 'secret-pass' }).success).toBe(false);
  });

  it('never takes the actor from the body', () => {
    expect(ConfirmedBody.safeParse({ ...ok, actor: 'web:someone-else' }).success).toBe(false);
    expect(RetireIndustryBody.safeParse({ ...ok, actor: 'x' }).success).toBe(false);
  });

  it('checks a retirement and a source', () => {
    expect(RetireIndustryBody.safeParse({ moveTo: 'spa', ...ok }).success).toBe(false);
    expect(RetireIndustryBody.safeParse({ moveTo: id, ...ok }).success).toBe(true);
    expect(AddIndustrySourceBody.safeParse({ channel: 'facebook', action: 'group', params: { url: 'https://facebook.com/groups/x' }, ...ok }).success).toBe(true);
    expect(AddIndustrySourceBody.safeParse({ channel: 'facebook', action: 'group', params: { URL: 'x' }, ...ok }).success).toBe(false);
  });
});
