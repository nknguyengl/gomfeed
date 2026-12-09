import 'server-only';

import { headers as requestHeaders } from 'next/headers';

import type { HubFetcher } from './fetcher';
import { HUB_URL } from './hub-url';

/** A hub that accepts the connection and then stalls must not hold the page for minutes. */
const SERVER_READ_TIMEOUT_MS = 10_000;

/** Cloudflare Access's signed assertion of the page request; the hub checks it on its back-office routes. */
export const ACCESS_ASSERTION_HEADER = 'cf-access-jwt-assertion';

/** Whether `path` is one of the hub's back-office routes (`/api/system/…`). */
const isSystemPath = (path: string) => new URL(path, 'http://hub.invalid').pathname.startsWith('/system/');

/**
 * The server's fetcher: the hub at `HUB_URL` with the cookie header of the page request as the
 * browser sent it (re-serialized cookies would re-encode signed values), never cached, given up
 * after a timeout. Back-office reads also carry the request's Cloudflare Access assertion. Only reads: writes come from the browser, where the hub's CSRF check sees this
 * app's origin.
 */
export const serverFetcher: HubFetcher = async (path, init) => {
  const method = init?.method ?? 'GET';
  if (method !== 'GET') throw new Error(`The server fetcher only reads; got ${method} ${path}`);
  const incoming = await requestHeaders();
  const cookie = incoming.get('cookie');
  const headers = new Headers(init?.headers);
  if (cookie) headers.set('cookie', cookie);
  // The web reaches the hub on its internal address, past Access: the back office's reads carry the
  // assertion Access gave this request, and no other read does.
  const assertion = isSystemPath(path) ? incoming.get(ACCESS_ASSERTION_HEADER) : null;
  if (assertion) headers.set(ACCESS_ASSERTION_HEADER, assertion);
  const timeout = AbortSignal.timeout(SERVER_READ_TIMEOUT_MS);
  const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  return fetch(`${HUB_URL}/api${path}`, { ...init, headers, signal, cache: 'no-store' });
};
