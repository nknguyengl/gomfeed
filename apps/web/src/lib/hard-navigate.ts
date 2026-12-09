/**
 * A full page load: the router cache, the query cache and every client state start over. Used when
 * the session changes (sign-in, sign-out, an expired session), so nothing of the last user stays.
 */
export function hardNavigate(href: string): void {
  window.location.assign(href);
}

/** The path and query of the page on screen, as a `next` target. */
export function currentPath(): string {
  return `${window.location.pathname}${window.location.search}`;
}

/** The login page that comes back to `next` once signed in. */
export const loginHref = (next?: string): string => (next ? `/login?next=${encodeURIComponent(next)}` : '/login');
