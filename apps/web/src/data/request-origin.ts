import 'server-only';

import { headers } from 'next/headers';

/** A bare host name or address with an optional port: nothing a shell would read as more than a word. */
const PLAIN_HOST = /^[A-Za-z0-9.-]+(:\d{1,5})?$/;

/**
 * The address the page was asked for (scheme and host), as the member sees it behind any proxy. Undefined
 * for a host that is not a plain name: the origin is pasted into commands members run in a shell.
 */
export async function requestOrigin(): Promise<URL | undefined> {
  const h = await headers();
  const host = (h.get('x-forwarded-host') ?? h.get('host'))?.split(',')[0]?.trim();
  if (!host || !PLAIN_HOST.test(host)) return undefined;
  const proto = h.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https' ? 'https' : 'http';
  try {
    return new URL(`${proto}://${host}`);
  } catch {
    return undefined;
  }
}
