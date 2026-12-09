import { describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';

import { orgApi, slugFor, unwrap } from './auth-client';

// better-auth keeps the `fetch` it saw when the client was made, so it is replaced before the import.
const sent = vi.hoisted(() => {
  const requests: { url: URL; body: unknown }[] = [];
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const text = await request.text();
    requests.push({ url: new URL(request.url), body: text ? JSON.parse(text) : null });
    return Response.json({ ok: true });
  };
  return requests;
});

describe('unwrap', () => {
  it('signals NEED_LOGIN for a missing session', async () => {
    const signedOut = unwrap(Promise.resolve({ data: null, error: { status: 401, code: 'UNAUTHORIZED', message: 'Unauthorized' } }));
    await expect(signedOut).rejects.toMatchObject({ status: 401, code: 'NEED_LOGIN' });
  });

  it('keeps a permission denial as FORBIDDEN with the hub message', async () => {
    const denied = unwrap(Promise.resolve({ data: null, error: { status: 403, code: 'YOU_ARE_NOT_ALLOWED_TO_DELETE_THIS_MEMBER', message: 'no' } }));
    await expect(denied).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', message: 'no' });
    await expect(denied).rejects.toBeInstanceOf(HubError);
  });

  it('returns the data of a successful call and fails an empty one', async () => {
    await expect(unwrap(Promise.resolve({ data: { id: 'x' }, error: null }))).resolves.toEqual({ id: 'x' });
    await expect(unwrap(Promise.resolve({ data: null, error: null }))).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});

describe('slugFor', () => {
  it('folds accents and keeps a random suffix', () => {
    expect(slugFor('Nhà Đất Thủ Đức')).toMatch(/^nha-a-t-thu-u-c-[0-9a-f]{8}$/);
    expect(slugFor('!!!')).toMatch(/^workspace-[0-9a-f]{8}$/);
  });
});

describe('orgApi', () => {
  it('sends the open workspace as the organization of every member call', async () => {
    const org = orgApi('ws-1');
    await org.listMembers();
    await org.listInvitations();
    await org.inviteMember('a@example.com', 'viewer');
    await org.updateMemberRole('m-1', 'operator');
    await org.removeMember('m-1');

    const [members, invitations, invite, role, remove] = sent;
    expect(members?.url.searchParams.get('organizationId')).toBe('ws-1');
    expect(invitations?.url.searchParams.get('organizationId')).toBe('ws-1');
    expect(invite?.body).toMatchObject({ email: 'a@example.com', role: 'viewer', organizationId: 'ws-1' });
    expect(role?.body).toMatchObject({ memberId: 'm-1', role: 'operator', organizationId: 'ws-1' });
    expect(remove?.body).toMatchObject({ memberIdOrEmail: 'm-1', organizationId: 'ws-1' });
  });
});
