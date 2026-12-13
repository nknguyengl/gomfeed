import { DEFAULT_DOWNLOAD_URL, DESKTOP_OSES, DOWNLOAD_ASSETS, type DesktopOs } from '@gomfeed/web-kit/desktop-download';

/** Where a counted click happened: the front page's top, the footer, or the download page. */
export type StatsPlace = 'hero' | 'footer' | 'download';
const PLACES: readonly string[] = ['hero', 'footer', 'download'] satisfies StatsPlace[];

const RELEASE_ORIGIN = new URL(DEFAULT_DOWNLOAD_URL).origin;

/**
 * The app a link downloads: a release host link to the Mac or Windows file. The checksums, the
 * release notes and every other link are not downloads and give undefined.
 */
export function downloadTarget(href: string): DesktopOs | undefined {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return undefined;
  }
  if (url.origin !== RELEASE_ORIGIN) return undefined;
  const file = url.pathname.split('/').pop();
  return DESKTOP_OSES.find((os) => DOWNLOAD_ASSETS[os] === file);
}

/** The place an element sits in, from the nearest `data-stats-place` around it. */
export function statsPlace(element: Element): StatsPlace | undefined {
  const place = element.closest('[data-stats-place]')?.getAttribute('data-stats-place');
  return place && PLACES.includes(place) ? (place as StatsPlace) : undefined;
}
