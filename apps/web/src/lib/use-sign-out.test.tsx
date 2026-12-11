import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HubError } from '@/data/hub/errors';

const signOut = vi.hoisted(() => vi.fn());
vi.mock('./auth-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./auth-client')>()),
  authClient: { signOut },
}));
const hardNavigate = vi.hoisted(() => vi.fn());
vi.mock('./hard-navigate', async (importOriginal) => ({ ...(await importOriginal<object>()), hardNavigate }));

import { useSignOut } from './use-sign-out';

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>;
}

afterEach(() => vi.clearAllMocks());

describe('useSignOut', () => {
  it('leaves for the login page, keeping where to come back to', async () => {
    signOut.mockResolvedValueOnce({ data: { success: true }, error: null });
    const { result } = renderHook(() => useSignOut('/invite/abc'), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalledWith(`/login?next=${encodeURIComponent('/invite/abc')}`));
  });

  it('forgets what the tab kept for this user, such as an unfinished setup', async () => {
    sessionStorage.setItem('onboarding-draft:u1:ws1', '{}');
    signOut.mockResolvedValueOnce({ data: { success: true }, error: null });
    const { result } = renderHook(() => useSignOut(), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(hardNavigate).toHaveBeenCalled());
    expect(sessionStorage.length).toBe(0);
  });

  it('stays where it is with the error when the hub did not end the session', async () => {
    signOut.mockResolvedValueOnce({ data: null, error: { status: 503, message: 'down' } });
    const { result } = renderHook(() => useSignOut(), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(HubError);
    expect(hardNavigate).not.toHaveBeenCalled();
  });

  it('calls a sign-out that never reached the hub unreachable, not the browser message', async () => {
    signOut.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { result } = renderHook(() => useSignOut(), { wrapper });
    act(() => result.current.mutate());
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(HubError);
    expect(result.current.error).toMatchObject({ status: 0, code: 'BUSY' });
    expect(hardNavigate).not.toHaveBeenCalled();
  });
});
