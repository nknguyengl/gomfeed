import { afterEach, describe, expect, it, vi } from 'vitest';

import { HubError } from './hub/errors';

vi.mock('server-only', () => ({}));
vi.mock('react', async (importOriginal) => ({ ...(await importOriginal<typeof import('react')>()), cache: (fn: unknown) => fn }));
vi.mock('next/navigation', () => ({
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));
const getPublicConfig = vi.hoisted(() => vi.fn());
vi.mock('./hub/public-config', () => ({ getPublicConfig }));
vi.mock('./hub/server-fetcher', () => ({ serverFetcher: vi.fn() }));

const { getSupportUrl } = await import('./support');

afterEach(() => vi.restoreAllMocks());

describe('getSupportUrl', () => {
  it("gives the hub's support link, or null when it has none", async () => {
    getPublicConfig.mockResolvedValueOnce({ mail: false, supportUrl: 'mailto:help@example.com' });
    await expect(getSupportUrl()).resolves.toBe('mailto:help@example.com');
    getPublicConfig.mockResolvedValueOnce({ mail: false, supportUrl: null });
    await expect(getSupportUrl()).resolves.toBeNull();
  });

  it('hides the entry, and logs why, when the hub cannot be read', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failure = new HubError(503, 'INTERNAL', 'down');
    getPublicConfig.mockRejectedValueOnce(failure);
    await expect(getSupportUrl()).resolves.toBeNull();
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('support link'), failure);
  });

  it("lets Next's own control flow through", async () => {
    getPublicConfig.mockRejectedValueOnce(new Error('NEXT_REDIRECT /login'));
    await expect(getSupportUrl()).rejects.toThrow('NEXT_REDIRECT /login');
  });
});
