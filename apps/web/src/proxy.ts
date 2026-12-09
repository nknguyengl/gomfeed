import { type NextRequest, NextResponse } from 'next/server';

import { REQUEST_URL_HEADER } from '@/data/session-header';

/**
 * Hands every page its own path and query in a request header, so a server check that sends the
 * reader to `/login` can bring them back to the same page. A value the client sent is replaced.
 */
export function proxy(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.set(REQUEST_URL_HEADER, `${request.nextUrl.pathname}${request.nextUrl.search}`);
  return NextResponse.next({ request: { headers } });
}

// Pages only: `/api` goes to the hub as it is, and built or public files, the guides' search and the app downloads need no session.
export const config = { matcher: ['/((?!api/|agent/|_next/|docs-search|brand/|favicon.ico|icon.svg|install\\.sh|install\\.ps1|download/).*)'] };
