import type { Breadcrumb, BrowserOptions, ErrorEvent } from '@sentry/nextjs';

/**
 * Error reports to Sentry from the browser and the Next server, off unless
 * `NEXT_PUBLIC_SENTRY_DSN` was set at build time (Next writes it into the bundle). The hub's
 * logger redaction cannot run here, so events and breadcrumbs get their own scrubbers:
 * - every URL loses its query and fragment (password reset tokens, `?code=`);
 * - request cookies, bodies and the cookie and authorization headers go;
 * - no user, IP or local variables are collected, and console breadcrumbs (which may quote a post
 *   or a draft) are dropped.
 * Tracing stays off: `/api/auth/*` and `/invite/*` carry tokens in their URLs and bodies.
 */

export const SENTRY_DSN = process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() || undefined;

/** Request headers never sent, in lower case. */
const DROPPED_HEADERS = new Set(['cookie', 'set-cookie', 'authorization']);

/** Breadcrumb data keys that hold a request or response body. */
const BODY_KEYS = new Set(['body', 'data', 'request_body', 'response_body', 'requestbody', 'responsebody', 'input']);

/** Keys whose string value is a URL (fetch, xhr and navigation breadcrumbs). */
const URL_KEYS = new Set(['url', 'from', 'to', 'href']);

/** A URL or an absolute path followed by a query or fragment; group 1 keeps what comes before. */
const URL_WITH_QUERY = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]*|(?<![\w/])\/[^\s?#"'<>]*)[?#][^\s"'<>]*/gi;

/** A URL with its query string and fragment cut off. */
export function stripQuery(url: string): string {
  const cut = url.search(/[?#]/);
  return cut === -1 ? url : url.slice(0, cut);
}

/** Free text with the query of every URL or path inside it removed. */
export function scrubText(text: string): string {
  return text.replace(URL_WITH_QUERY, '$1');
}

function scrubValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) return value.map((item) => scrubValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const lower = key.toLowerCase();
    if (DROPPED_HEADERS.has(lower) || BODY_KEYS.has(lower)) continue;
    out[key] = URL_KEYS.has(lower) && typeof inner === 'string' ? stripQuery(inner) : scrubValue(inner, depth + 1);
  }
  return out;
}

function scrubHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!DROPPED_HEADERS.has(name.toLowerCase())) out[name] = scrubText(value);
  }
  return out;
}

/** `beforeSend`: the event without tokens, credentials, bodies or user details. */
export function scrubEvent(event: ErrorEvent): ErrorEvent {
  const out: ErrorEvent = { ...event };
  delete out.user;
  if (out.request) {
    const { url, headers, method } = out.request;
    out.request = {
      ...(method ? { method } : {}),
      ...(url ? { url: stripQuery(url) } : {}),
      ...(headers ? { headers: scrubHeaders(headers) } : {}),
    };
  }
  if (out.message) out.message = scrubText(out.message);
  if (out.logentry) out.logentry = { ...out.logentry, ...(out.logentry.message ? { message: scrubText(out.logentry.message) } : {}) };
  if (out.transaction) out.transaction = stripQuery(out.transaction);
  if (out.exception?.values) {
    out.exception = {
      ...out.exception,
      values: out.exception.values.map((value) => ({ ...value, ...(value.value ? { value: scrubText(value.value) } : {}) })),
    };
  }
  if (out.breadcrumbs) out.breadcrumbs = out.breadcrumbs.map(scrubBreadcrumb).filter((crumb): crumb is Breadcrumb => crumb !== null);
  if (out.extra) out.extra = scrubValue(out.extra) as typeof out.extra;
  if (out.contexts) out.contexts = scrubValue(out.contexts) as typeof out.contexts;
  return out;
}

/** `beforeBreadcrumb`: console lines dropped; URLs without queries, no bodies. */
export function scrubBreadcrumb(breadcrumb: Breadcrumb): Breadcrumb | null {
  if (breadcrumb.category === 'console') return null;
  const out: Breadcrumb = { ...breadcrumb };
  if (out.message) out.message = scrubText(out.message);
  if (out.data) out.data = scrubValue(out.data) as Record<string, unknown>;
  return out;
}

/** What every runtime (browser, Node, edge) passes to `Sentry.init`. */
export function sentryOptions(dsn: string) {
  return {
    dsn,
    // Errors only: no tracesSampleRate or tracesSampler, so no request or navigation is traced.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
    },
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  } satisfies BrowserOptions;
}
