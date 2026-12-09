import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TEST_WORKSPACE_ID } from '@/test/workspace';

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    // It throws in Next, ending the render; the mock does the same.
    throw new Error('NEXT_NOT_FOUND');
  }),
);
const redirect = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ notFound, redirect, unstable_rethrow: () => undefined }));
vi.mock('server-only', () => ({}));
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key: string) => key, getLocale: async () => 'vi' }));
const requireSystemAdmin = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('@/data/session', () => ({ requireSystemAdmin }));
const serverFetcher = vi.hoisted(() => vi.fn());
vi.mock('@/data/hub/server-fetcher', () => ({ serverFetcher }));

const { default: UsersPage } = await import('./users/page');
const { default: WorkspacePage } = await import('./workspaces/[id]/page');
const { default: SignalsPage } = await import('./signals/page');
const { default: AdminHomePage } = await import('./page');
const { ADMIN_NAV } = await import('@/features/admin/shell/admin-nav');

beforeEach(() => vi.clearAllMocks());

describe('the back-office pages the hub records each read of', () => {
  it('check the admin and leave the read to the browser', async () => {
    await UsersPage();
    await WorkspacePage({ params: Promise.resolve({ id: TEST_WORKSPACE_ID }), searchParams: Promise.resolve({}) });
    await SignalsPage();
    expect(requireSystemAdmin).toHaveBeenCalledTimes(3);
    expect(serverFetcher).not.toHaveBeenCalled();
  });

  it('show nothing to anyone but a system admin', async () => {
    requireSystemAdmin.mockImplementationOnce(async () => notFound());
    await expect(UsersPage()).rejects.toThrow('NEXT_NOT_FOUND');
    requireSystemAdmin.mockImplementationOnce(async () => notFound());
    await expect(SignalsPage()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('have no page for a workspace that is not an id', async () => {
    await expect(WorkspacePage({ params: Promise.resolve({ id: 'acme' }), searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_NOT_FOUND');
    expect(serverFetcher).not.toHaveBeenCalled();
  });
});

describe('the back office home', () => {
  it('opens on the signal room, first in the sidebar', async () => {
    await AdminHomePage();
    expect(requireSystemAdmin).toHaveBeenCalledOnce();
    expect(redirect).toHaveBeenCalledWith('/admin/signals');
    expect(ADMIN_NAV[0]).toMatchObject({ key: 'signals', href: '/admin/signals' });
  });
});
