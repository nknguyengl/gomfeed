// Control characters are dropped by URL parsers (`/\t/evil.com` becomes `//evil.com`) and a
// backslash counts as a slash, so either one can turn a path into a protocol-relative URL.
const UNSAFE_IN_PATH = /[\u0000-\u001f\\]/;

/** A fixed origin to resolve against: the result only has to stay on it, whatever host serves the app. */
const BASE = 'http://next.invalid';

/**
 * Only same-origin paths are accepted as a post-login target (no open redirect). The raw value and
 * its percent-decoded form are both checked, because a router may decode the path before the
 * browser sees it. Returns the normalized path, query and hash, or `/`. Pure: the same answer on
 * the server and in the browser.
 */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/';
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return '/';
  }
  for (const form of [value, decoded]) {
    if (UNSAFE_IN_PATH.test(form) || form.startsWith('//')) return '/';
  }
  try {
    const url = new URL(value, BASE);
    if (url.origin !== BASE) return '/';
    // Dot segments collapse only here (`/..//evil.com` becomes `//evil.com`), so the result is checked again.
    const out = `${url.pathname}${url.search}${url.hash}`;
    return out.startsWith('//') ? '/' : out;
  } catch {
    return '/';
  }
}

const AUTH_PAGES = ['/login', '/sign-up', '/forgot-password', '/reset-password'];

/** The way into the app for a signed-in user; `/` leads there too, one redirect later. */
export const APP_HOME = '/app';

/**
 * Where to go after signing in: `safeNext`, but never back to a sign-in, sign-up or account mail
 * page, which would send a signed-in user round in a loop, nor to the root: both mean the app.
 */
export function authTarget(value: unknown): string {
  const next = safeNext(value);
  const path = next.split(/[?#]/, 1)[0] ?? '';
  return path === '/' || AUTH_PAGES.includes(path) ? APP_HOME : next;
}
