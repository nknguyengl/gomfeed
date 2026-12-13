// The gomfeed-site Worker script (apps/site/wrangler.jsonc). Cloudflare runs it first only for
// /gx/* (`run_worker_first`); every page and file is served as a static asset without it. A request
// for a file the site does not have, sent by anything but a browser navigation, also comes here, so
// anything outside /gx/ goes back to the assets, which answer with 404.html as before.
// Cloudflare reads every export of this module as a handler: export nothing else from it.
import { isStatsPath, MAX_BODY_BYTES, statsRoute, upstreamHeaders, visitorCountry, withCountryIn, type StatsRoute } from './stats-proxy';

/** What the Worker is given: the site's files (the `ASSETS` binding). */
export interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
}

/** The part of Cloudflare's `request.cf` the Worker reads. */
type CfRequest = Request & { cf?: { country?: unknown } };

/** Cloudflare's edge cache, which the DOM types do not know. */
const edgeCache = () => (caches as unknown as { default: Cache }).default;

const status = (code: number) => new Response(null, { status: code });

/** PostHog's answer without any cookie, so gomfeed.com never sets one through the proxy. */
function withoutCookies(response: Response): Response {
  const out = new Response(response.body, response);
  out.headers.delete('set-cookie');
  return out;
}

/** The project's remote config, kept in the edge cache by its path (a query never makes a new entry). */
async function proxyConfig(url: URL, upstream: URL, headers: Headers, waitUntil: (p: Promise<unknown>) => void): Promise<Response> {
  const cache = edgeCache();
  const key = new Request(`${url.origin}${url.pathname}`);
  const hit = await cache.match(key);
  if (hit) return hit;
  const response = withoutCookies(await fetch(upstream, { headers, redirect: 'manual' }));
  if (response.status === 200) waitUntil(cache.put(key, response.clone()));
  return response;
}

/** Events, with the visitor's country, and flag calls, passed on as they came. */
async function proxyCall(request: CfRequest, route: StatsRoute, headers: Headers): Promise<Response> {
  let body: BodyInit | undefined;
  if (request.method === 'POST') {
    if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return status(413);
    const raw = await request.arrayBuffer();
    if (raw.byteLength > MAX_BODY_BYTES) return status(413);
    body = raw;
    if (route.kind === 'events') {
      const text = new TextDecoder().decode(raw);
      const changed = withCountryIn(text, route.upstream.searchParams.get('compression'), visitorCountry(request.cf?.country));
      if (changed !== text) {
        body = changed;
        headers.delete('content-length');
      }
    }
  }
  return withoutCookies(await fetch(route.upstream, { method: request.method, headers, body, redirect: 'manual' }));
}

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    if (!isStatsPath(url.pathname)) return env.ASSETS.fetch(request);
    const route = statsRoute(request.method, url);
    if (!route) return status(404);
    const headers = upstreamHeaders(request.headers);
    if (route.kind === 'config') return proxyConfig(url, route.upstream, headers, (p) => ctx.waitUntil(p));
    return proxyCall(request, route, headers);
  },
};
