import { createMDX } from 'fumadocs-mdx/next';
import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');
// The guides, compiled from the web app's MDX where src/lib/docs-source.ts reads them.
const withMDX = createMDX();

/**
 * gomfeed.com is plain files: `next build` exports every page to `out/`, which Cloudflare serves
 * as static assets. No server runs, so nothing here may read a cookie, a header or a session; the
 * language comes from the path (Vietnamese at the root, English under /en).
 */
const nextConfig: NextConfig = {
  output: 'export',
  // `out/download/index.html` answers `/download/` as a static host serves folders.
  trailingSlash: true,
  // No image server behind a static host.
  images: { unoptimized: true },
  // The web kit exports its TypeScript source; Next compiles it like the site's own code.
  transpilePackages: ['@gomfeed/web-kit'],
  // `next dev` would otherwise write an AGENTS.md into the app; the repo keeps its own agent docs.
  agentRules: false,
  // One branded 404.html for every address the site does not have (src/app/global-not-found.tsx).
  experimental: { globalNotFound: true },
};

export default withMDX(withNextIntl(nextConfig));
