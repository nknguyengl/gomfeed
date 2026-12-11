import { describe, expect, it, vi } from 'vitest';

// fumadocs-mdx starts esbuild, which refuses to run under jsdom; the guides' build is checked by `next build`.
vi.mock('fumadocs-mdx/next', () => ({ createMDX: () => (config: unknown) => config }));

import config, { INSTALL_SCRIPT_HEADERS, SECURITY_HEADERS } from '../next.config';

describe('next config', () => {
  it("sends every /api call and gomfeed's agent API to the hub", async () => {
    const rewrites = await config.rewrites?.();
    expect(rewrites).toEqual([
      { source: '/api/:path*', destination: 'http://127.0.0.1:3100/api/:path*' },
      { source: '/agent/:path*', destination: 'http://127.0.0.1:3100/agent/:path*' },
    ]);
  });

  it('keeps every page out of frames and sniffing, as the hub did', async () => {
    const headers = await config.headers?.();
    expect(headers?.[0]).toEqual({ source: '/((?!api/|agent/).*)', headers: SECURITY_HEADERS });
    expect(Object.fromEntries(SECURITY_HEADERS.map(({ key, value }) => [key.toLowerCase(), value]))).toMatchObject({
      'x-frame-options': 'DENY',
      'content-security-policy': "frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
    });
  });

  it('opens the app at the root, since the front page lives on gomfeed.com', async () => {
    expect(await config.redirects?.()).toContainEqual({ source: '/', destination: '/app', permanent: false });
  });

  it('sends the old address of the sources guide to its new one', async () => {
    expect(await config.redirects?.()).toContainEqual({
      source: '/docs/sources-and-topics',
      destination: '/docs/sources',
      permanent: true,
    });
  });

  it('turns on forbidden() and lets the event stream idle past the proxy default', () => {
    expect(config.experimental).toMatchObject({ authInterrupts: true, proxyTimeout: 120_000 });
  });

  it('serves the install scripts as text that caches only briefly', async () => {
    const headers = await config.headers?.();
    expect(headers?.[1]).toEqual({ source: '/:script(install\\.sh|install\\.ps1)', headers: INSTALL_SCRIPT_HEADERS });
    expect(Object.fromEntries(INSTALL_SCRIPT_HEADERS.map(({ key, value }) => [key.toLowerCase(), value]))).toEqual({
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'public, max-age=300',
    });
  });
});
