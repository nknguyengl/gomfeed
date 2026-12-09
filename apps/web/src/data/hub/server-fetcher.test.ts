import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ cookie: 'better-auth.session_token=a%2Bb=', 'cf-access-jwt-assertion': 'signed.jwt' }),
}));

const { serverFetcher } = await import('./server-fetcher');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('serverFetcher', () => {
  it('reads the hub with the cookie of the page request, uncached', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await serverFetcher('/w/ws-1/sources', { method: 'GET' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://127.0.0.1:3100/api/w/ws-1/sources');
    expect(new Headers(init.headers).get('cookie')).toBe('better-auth.session_token=a%2Bb=');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('passes the Access assertion on to the back-office routes only', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await serverFetcher('/system/workspaces?page=1');
    await serverFetcher('/w/ws-1/sources');
    await serverFetcher('/me?next=/system/x');
    const sent = (fetch.mock.calls as unknown as [string, RequestInit][]).map(([, init]) => new Headers(init.headers).get('cf-access-jwt-assertion'));
    expect(sent).toEqual(['signed.jwt', null, null]);
  });

  it('refuses to write', async () => {
    vi.stubGlobal('fetch', vi.fn());
    await expect(serverFetcher('/w/ws-1/sources', { method: 'POST' })).rejects.toThrow(/only reads/);
  });
});
