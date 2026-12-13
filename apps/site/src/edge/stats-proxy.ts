// The gomfeed.com side of the site statistics: what the Worker does with a request under /gx/ before
// PostHog Cloud EU sees it. Pure functions over standard Request/Headers, so tests run them in Node.
// Nothing here may import from outside src/edge: the deploy job bundles this folder on its own.

/** The folder on gomfeed.com that the page script sends its statistics to. */
export const STATS_PREFIX = '/gx/';
const API_HOST = 'eu.i.posthog.com';
const ASSET_HOST = 'eu-assets.i.posthog.com';

/** The PostHog paths that carry events: only their bodies get the visitor's country. */
const EVENT_PATHS = new Set(['/e/', '/i/v0/e/']);
/** Feature flag calls, which posthog-js may make; the site uses no flags, so they pass unchanged. */
const FLAG_PATHS = new Set(['/flags/', '/decide/']);
/** The project's remote config, the one file the page script reads from PostHog's asset host. */
const CONFIG_PATH = /^\/array\/[A-Za-z0-9_-]{1,128}\/config$/;

/** The largest body the proxy forwards. Page events are a few kilobytes; a bigger body is not from the site. */
export const MAX_BODY_BYTES = 1_000_000;

/** Whether a gomfeed.com path belongs to the statistics proxy. */
export function isStatsPath(pathname: string): boolean {
  return pathname.startsWith(STATS_PREFIX);
}

/**
 * What a proxied request is, and where PostHog answers it: the same path without the prefix, with
 * its query. Only the calls the page script makes are proxied; anything else under /gx/ (PostHog's
 * API, its other files) is undefined, so gomfeed.com never relays more of PostHog than it needs.
 */
export interface StatsRoute {
  kind: 'config' | 'events' | 'flags';
  upstream: URL;
}

export function statsRoute(method: string, url: URL): StatsRoute | undefined {
  if (!isStatsPath(url.pathname)) return undefined;
  const path = url.pathname.slice(STATS_PREFIX.length - 1);
  const at = (host: string) => new URL(`https://${host}${path}${url.search}`);
  if (method === 'GET' && CONFIG_PATH.test(path)) return { kind: 'config', upstream: at(ASSET_HOST) };
  if (method === 'POST' && EVENT_PATHS.has(path)) return { kind: 'events', upstream: at(API_HOST) };
  if ((method === 'POST' || method === 'GET') && FLAG_PATHS.has(path)) return { kind: 'flags', upstream: at(API_HOST) };
  return undefined;
}

/**
 * The headers PostHog gets: no gomfeed.com cookie, no Authorization (the page script sends none, and
 * the proxy must not carry anyone's personal PostHog key), and the visitor's own IP in
 * X-Forwarded-For. Without it every visitor would look like a Cloudflare address, and the cookieless
 * daily count would fold different people into one.
 */
export function upstreamHeaders(incoming: Headers): Headers {
  const headers = new Headers(incoming);
  headers.delete('cookie');
  headers.delete('host');
  headers.delete('authorization');
  headers.set('x-forwarded-for', incoming.get('cf-connecting-ip') ?? '');
  return headers;
}

/**
 * Cloudflare's country for the visitor, when it is a real one: `XX` means unknown and `T1` is Tor.
 * Cookieless events lose their IP before PostHog looks up a country, so the Worker gives it instead.
 */
export function visitorCountry(country: unknown): string | undefined {
  if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country) || country === 'XX') return undefined;
  return country;
}

type EventLike = { properties?: Record<string, unknown> };

const isEvent = (value: unknown): value is EventLike =>
  typeof value === 'object' && value !== null && !Array.isArray(value) &&
  ((value as EventLike).properties === undefined ||
    (typeof (value as EventLike).properties === 'object' && (value as EventLike).properties !== null));

/** The events a body carries: one event, a list of them, or `{ batch: [...] }`; undefined for anything else. */
function eventsOf(body: unknown): EventLike[] | undefined {
  if (Array.isArray(body)) return body.every(isEvent) ? body : undefined;
  if (typeof body === 'object' && body !== null && 'batch' in body) {
    const batch = (body as { batch: unknown }).batch;
    return Array.isArray(batch) && batch.every(isEvent) ? batch : undefined;
  }
  return isEvent(body) ? [body] : undefined;
}

/**
 * An event body with `$geoip_country_code` set on each event. A body it cannot read (not JSON, or
 * not shaped as events) comes back unchanged: the event then arrives without a country, not lost.
 */
export function withCountry(body: string, country: string | undefined): string {
  if (!country) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return body;
  }
  const events = eventsOf(parsed);
  if (!events) return body;
  for (const event of events) event.properties = { ...event.properties, $geoip_country_code: country };
  return JSON.stringify(parsed);
}

/** Base64 of UTF-8 text, as posthog-js writes it, and back. */
function fromBase64(text: string): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(text.trim()), (c) => c.charCodeAt(0)));
}
function toBase64(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/**
 * An event body as the page sent it, with the country added. posthog-js posts plain JSON, except a
 * beacon (a click that leaves the page), which it sends as base64 JSON with `compression=base64`, or,
 * when the browser refuses the beacon, as a `data=<url-encoded base64>` form. Any other encoding, or
 * a body that does not decode, passes unchanged.
 */
export function withCountryIn(body: string, compression: string | null, country: string | undefined): string {
  if (!country) return body;
  if (!compression) return withCountry(body, country);
  if (compression !== 'base64') return body;
  const form = body.startsWith('data=');
  let json: string;
  try {
    json = fromBase64(form ? decodeURIComponent(body.slice('data='.length)) : body);
  } catch {
    return body;
  }
  const changed = withCountry(json, country);
  if (changed === json) return body;
  return form ? `data=${encodeURIComponent(toBase64(changed))}` : toBase64(changed);
}
