/** The anchor attributes of the support link (`HUB_SUPPORT_URL`, already checked by the hub to be https: or mailto:). */
export interface SupportLinkProps {
  href: string;
  target?: '_blank';
  rel?: 'noopener noreferrer';
}

/**
 * A web page (a fanpage or a group) opens in a new tab without handing it this page's window or
 * address; a mailto: link opens the mail app, so it gets no target.
 */
export function supportLinkProps(url: string): SupportLinkProps {
  return url.startsWith('mailto:') ? { href: url } : { href: url, target: '_blank', rel: 'noopener noreferrer' };
}

/** Where a problem is reported when the hub sets no support link: the project's GitHub issues. */
export const ISSUES_URL = 'https://github.com/nknguyengl/gomfeed/issues';
