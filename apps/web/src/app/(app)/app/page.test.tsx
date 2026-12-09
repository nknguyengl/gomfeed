import { describe, expect, it, vi } from 'vitest';

import { TEST_ME, TEST_WORKSPACE_ID } from '@/test/workspace';

const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
);
vi.mock('next/navigation', () => ({ redirect }));
const getMe = vi.hoisted(() => vi.fn());
vi.mock('@/data/session', () => ({ getMe }));

import AppHomePage from './page';

describe('the app entry', () => {
  it('sends a reader without a session to the login page', async () => {
    getMe.mockResolvedValueOnce(null);
    await expect(AppHomePage()).rejects.toThrow('NEXT_REDIRECT /login');
  });

  it("opens the user's default workspace", async () => {
    getMe.mockResolvedValueOnce(TEST_ME);
    await expect(AppHomePage()).rejects.toThrow(`NEXT_REDIRECT /w/${TEST_WORKSPACE_ID}`);
  });

  it('falls back to the first workspace, then to the picker', async () => {
    getMe.mockResolvedValueOnce({ ...TEST_ME, defaultWorkspaceId: null });
    await expect(AppHomePage()).rejects.toThrow(`NEXT_REDIRECT /w/${TEST_WORKSPACE_ID}`);
    getMe.mockResolvedValueOnce({ ...TEST_ME, defaultWorkspaceId: null, workspaces: [] });
    await expect(AppHomePage()).rejects.toThrow('NEXT_REDIRECT /select-workspace');
  });
});
