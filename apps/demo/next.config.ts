import { statsKey } from '@gomfeed/web-kit/stats/key';
import type { NextConfig } from 'next';

/**
 * gomfeed.com/demo is plain files: `next build` exports it to `out/`, which the site's deploy puts
 * under its own `out/demo`. No server runs, so the app's server actions, cookies and session do not
 * exist here; src/shell gives the screens what they need instead.
 */
const nextConfig: NextConfig = {
  output: 'export',
  basePath: '/demo',
  // The static host answers folders by their index.html, like the site around it.
  trailingSlash: true,
  // No image server behind a static host.
  images: { unoptimized: true },
  // Both export their TypeScript source; Next compiles them like the demo's own code.
  transpilePackages: ['@gomfeed/contracts', '@gomfeed/web-kit'],
  // `next dev` would otherwise write an AGENTS.md into the app; the repo keeps its own agent docs.
  agentRules: false,
  // The site's own visit counts, on its deploy only: without the key no statistics code loads.
  env: { NEXT_PUBLIC_STATS_KEY: statsKey(process.env.GOMFEED_POSTHOG_KEY) },
};

export default nextConfig;
