/** The hub the app talks to when no `HUB_URL` is set: the local e2e hub (`pnpm --filter web dev:hub`). */
export const DEFAULT_HUB_URL = 'http://127.0.0.1:3100';

/**
 * The hub's origin from `HUB_URL`: http(s) and an origin only, no path, query or credentials.
 * `next.config.ts` writes it into the build's rewrites, so changing it needs a new build.
 */
export function parseHubUrl(value: string | undefined): string {
  const raw = value?.trim() || DEFAULT_HUB_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`HUB_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`HUB_URL must be http or https: ${raw}`);
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    throw new Error(`HUB_URL must be an origin only, without path, query or credentials: ${raw}`);
  }
  return url.origin;
}

export const HUB_URL = parseHubUrl(process.env.HUB_URL);
