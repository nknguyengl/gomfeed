import path from 'node:path';

import { createMDX } from 'fumadocs-mdx/next';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

import { HUB_URL } from './src/data/hub/hub-url';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
// The user guides in content/docs, compiled from MDX where src/lib/docs-source.ts reads them.
const withMDX = createMDX();

/** The headers the hub puts on every answer, kept on the pages Next now serves (no full CSP yet). */
export const SECURITY_HEADERS = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'same-origin' },
];

/** The per-user install scripts in public/, shown as text in a browser and re-read within minutes. */
export const INSTALL_SCRIPT_HEADERS = [
  { key: 'Content-Type', value: 'text/plain; charset=utf-8' },
  { key: 'Cache-Control', value: 'public, max-age=300' },
];

// cacheComponents stays off: every root layout read the locale cookie, so every route is dynamic.
const nextConfig: NextConfig = {
  // A self-contained server (`.next/standalone`) for apps/web/Dockerfile; files are traced from the
  // repository root so the workspace package and pnpm's node_modules layout come along.
  output: 'standalone',
  outputFileTracingRoot: path.join(import.meta.dirname, '../..'),
  // The workspace packages export their TypeScript source; Next compiles them like app code.
  transpilePackages: ['@gomfeed/contracts', '@gomfeed/web-kit'],
  // `next dev` would otherwise write an AGENTS.md into the app; the repo keeps its own agent docs.
  agentRules: false,
  experimental: {
    // `forbidden()` renders forbidden.tsx for a page the member may not open.
    authInterrupts: true,
    // Two root layouts (the guides and the app): a path no route matches renders global-not-found.tsx.
    globalNotFound: true,
    // The hub pings the event stream every 25s; the rewrite proxy's default idle timeout is 30s.
    proxyTimeout: 120_000,
  },
  // The front page lives on gomfeed.com (apps/site); a self-hosted install opens on the app, which
  // sends a visitor without a session on to sign in. Not permanent, so a browser does not keep it.
  async redirects() {
    return [
      { source: '/', destination: '/app', permanent: false },
      // The guide was renamed; old links still land on it.
      { source: '/docs/sources-and-topics', destination: '/docs/sources', permanent: true },
    ];
  },
  // Same origin for the browser: /api goes to the hub, so its cookies and CSRF check see this origin.
  // /agent too, so `gomfeed login --url <this origin>` reaches the hub's agent API as behind the proxy.
  async rewrites() {
    return [
      { source: '/api/:path*', destination: `${HUB_URL}/api/:path*` },
      { source: '/agent/:path*', destination: `${HUB_URL}/agent/:path*` },
    ];
  },
  async headers() {
    // `/api` and `/agent` answers are the hub's own and already carry its headers.
    return [
      { source: '/((?!api/|agent/).*)', headers: SECURITY_HEADERS },
      // `curl … | sh` and `irm … | iex` read these as text; a release changes them, so they are not kept long.
      { source: '/:script(install\\.sh|install\\.ps1)', headers: INSTALL_SCRIPT_HEADERS },
    ];
  },
};

export default withMDX(withNextIntl(nextConfig));
