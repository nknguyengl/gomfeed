import { afterEach, describe, expect, it, vi } from 'vitest';

import { browserFetcher } from './fetcher';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('browserFetcher', () => {
  it('calls /api on this origin with the session cookie', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await browserFetcher('/me', { method: 'GET' });
    expect(fetch).toHaveBeenCalledWith('/api/me', { method: 'GET', credentials: 'same-origin' });
  });

  it('refuses to run on the server, where a query must use the server fetcher', () => {
    vi.stubGlobal('window', undefined);
    expect(() => browserFetcher('/me')).toThrow(/on the server/);
  });
});
