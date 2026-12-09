/**
 * Whether a link from a feed may be rendered as a link: only http(s). Post URLs are scraped from
 * third-party networks, and React blocks `javascript:` but not `data:` or other schemes.
 */
export function isWebUrl(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || protocol === 'http:';
  } catch {
    return false;
  }
}
