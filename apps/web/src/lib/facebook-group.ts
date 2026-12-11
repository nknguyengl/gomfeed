// A Facebook group is stored by the last part of its link (an id or a short name). People copy the
// whole link from the browser, so the forms accept that too and keep only the part the hub needs.

const FACEBOOK_HOST = /^(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com)$/;

/** Facebook pages under `/groups/` that are not a group: a link to them names no group. */
const NOT_A_GROUP = new Set(['feed', 'discover', 'joins', 'search', 'create', 'notifications']);

/** `part` with its %-escapes undone, or `null` when one is broken (a link cut short mid-escape). */
function decoded(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * The group id or short name in `text`: from a pasted group link (any facebook.com host, with or
 * without `https://`, query or trailing slash), or `text` itself trimmed when it is not such a
 * link. The caller's schema still decides whether the result is a valid group.
 */
export function facebookGroupOf(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.includes('/')) return trimmed;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return trimmed;
  }
  if (!FACEBOOK_HOST.test(url.hostname.toLowerCase())) return trimmed;
  const parts = url.pathname.split('/').filter(Boolean);
  const at = parts.indexOf('groups');
  const group = at === -1 ? undefined : parts[at + 1];
  const name = group ? decoded(group) : null;
  return name && !NOT_A_GROUP.has(name.toLowerCase()) ? name : trimmed;
}
