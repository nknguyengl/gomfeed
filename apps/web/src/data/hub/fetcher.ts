/**
 * Sends one call to the hub. `path` is relative to the hub's `/api` (`/me`, `/w/:ws/sources`); the
 * fetcher adds the origin and the session: the browser's cookie on the same origin, or the
 * request's cookie on the server.
 */
export type HubFetcher = (path: string, init?: RequestInit) => Promise<Response>;

/** The browser's fetcher: `/api` on this origin, which Next rewrites to the hub. */
export const browserFetcher: HubFetcher = (path, init) => {
  // A query that runs while the server renders must read through the server fetcher instead.
  if (typeof window === 'undefined') throw new Error(`The browser fetcher was called on the server for ${path}`);
  return fetch(`/api${path}`, { ...init, credentials: 'same-origin' });
};
