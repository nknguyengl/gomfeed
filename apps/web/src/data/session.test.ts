import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HubError } from './hub/errors';

vi.mock('server-only', () => ({}));
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), cache: (fn: unknown) => fn }));

const state = vi.hoisted(() => ({ url: null as string | null }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(state.url ? { 'x-url': state.url } : {}),
}));

const nav = vi.hoisted(() => ({
  // Both throw in Next, ending the render; the mocks do the same so nothing after them runs.
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  forbidden: vi.fn(() => {
    throw new Error('NEXT_FORBIDDEN');
  }),
  unstable_rethrow: vi.fn((error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  }),
}));
vi.mock('next/navigation', () => nav);

const readMe = vi.hoisted(() => vi.fn());
vi.mock('./hub/me', () => ({ getMe: readMe, getMyMemberId: vi.fn() }));
vi.mock('./hub/server-fetcher', () => ({ serverFetcher: vi.fn() }));

const { getMe, getSessionUserId, requirePermission, requireSystemAdmin, requireWorkspace } = await import('./session');

const WS = '6f1c2a8e-4b3d-4e5f-9a7b-1c2d3e4f5a6b';
const OTHER_WS = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';

const ME = {
  user: { id: 'u-1', email: 'a@example.com', name: 'Ann' },
  workspaces: [{ id: WS, name: 'Acme', slug: 'acme', role: 'viewer', permissions: ['workspace:read', 'lead:read'] }],
  defaultWorkspaceId: WS,
};

beforeEach(() => {
  state.url = `/w/${WS}/leads?lead=x`;
});
afterEach(() => vi.clearAllMocks());

describe('session', () => {
  it('reads no session as null and throws every other hub failure', async () => {
    readMe.mockRejectedValueOnce(new HubError(401, 'NEED_LOGIN', 'no session'));
    await expect(getMe()).resolves.toBeNull();
    readMe.mockRejectedValueOnce(new HubError(503, 'BUSY', 'down'));
    await expect(getMe()).rejects.toMatchObject({ code: 'BUSY' });
  });

  it('sends a reader without a session to /login, keeping the path and query', async () => {
    readMe.mockRejectedValue(new HubError(401, 'NEED_LOGIN', 'no session'));
    await expect(requireWorkspace(WS)).rejects.toThrow('NEXT_REDIRECT');
    expect(nav.redirect).toHaveBeenCalledWith(`/login?next=${encodeURIComponent(`/w/${WS}/leads?lead=x`)}`);
  });

  it('sends a non-member to the workspace picker and returns the workspace of a member', async () => {
    readMe.mockResolvedValue(ME);
    await expect(requireWorkspace(OTHER_WS)).rejects.toThrow('NEXT_REDIRECT /select-workspace');
    await expect(requireWorkspace(WS)).resolves.toMatchObject({ workspace: { id: WS, role: 'viewer' } });
  });

  it('has no page for a workspace that is not an id', async () => {
    readMe.mockResolvedValue(ME);
    await expect(requireWorkspace('acme')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(readMe).not.toHaveBeenCalled();
  });

  it('sends an id in capitals to the same page in lower case, query and all', async () => {
    readMe.mockResolvedValue(ME);
    state.url = `/w/${WS.toUpperCase()}/leads?lead=x`;
    await expect(requireWorkspace(WS.toUpperCase())).rejects.toThrow(`NEXT_REDIRECT /w/${WS}/leads?lead=x`);
  });

  it('is forbidden for a page the role does not grant', async () => {
    readMe.mockResolvedValue(ME);
    await expect(requirePermission(WS, 'lead:read')).resolves.toBeDefined();
    await expect(requirePermission(WS, 'source:manage')).rejects.toThrow('NEXT_FORBIDDEN');
  });

  it('gives the user id without throwing when the hub is down', async () => {
    readMe.mockRejectedValueOnce(new HubError(503, 'BUSY', 'down'));
    await expect(getSessionUserId()).resolves.toBeNull();
    readMe.mockResolvedValueOnce(ME);
    await expect(getSessionUserId()).resolves.toBe('u-1');
  });

  it('has no back office for anyone but a system admin', async () => {
    readMe.mockResolvedValue(ME);
    await expect(requireSystemAdmin()).rejects.toThrow('NEXT_NOT_FOUND');
    readMe.mockResolvedValue({ ...ME, systemAdmin: false });
    await expect(requireSystemAdmin()).rejects.toThrow('NEXT_NOT_FOUND');
    readMe.mockResolvedValue({ ...ME, systemAdmin: true });
    await expect(requireSystemAdmin()).resolves.toMatchObject({ user: { id: 'u-1' } });
  });

  it('sends a reader without a session to /login before the back office', async () => {
    readMe.mockRejectedValue(new HubError(401, 'NEED_LOGIN', 'no session'));
    state.url = '/admin/users';
    await expect(requireSystemAdmin()).rejects.toThrow('NEXT_REDIRECT');
    expect(nav.redirect).toHaveBeenCalledWith(`/login?next=${encodeURIComponent('/admin/users')}`);
  });
});
