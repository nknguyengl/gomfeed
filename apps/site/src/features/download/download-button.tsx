'use client';

import { latestAssetUrl } from '@gomfeed/web-kit/desktop-download';

import { LinkButton } from '../../components/link-button';
import { ActionArrow } from '../landing/landing-icons';
import { useDesktopOs } from './use-desktop-os';

export interface DownloadLabels {
  /** The button when the system is not known: it opens the download page. */
  any: string;
  mac: string;
  windows: string;
}

/**
 * The main download: on a Mac or a Windows PC the app's file for it, anywhere else the download
 * page. Before the browser says which system it is, the button opens the download page.
 */
export function DownloadButton({ labels, allHref, size }: { labels: DownloadLabels; allHref: string; size?: 'default' | 'lg' }) {
  const os = useDesktopOs();
  return (
    <LinkButton size={size} href={os ? latestAssetUrl(os) : allHref} data-os={os ?? 'any'}>
      {os ? labels[os] : labels.any}
      <ActionArrow />
    </LinkButton>
  );
}

/**
 * The way to the other systems under a button that downloads one file. Until then it is hidden
 * (out of sight and of the tab order) but keeps its line, so the page does not move when the
 * browser's system becomes known.
 */
export function OtherSystemsLink({ label, allHref }: { label: string; allHref: string }) {
  const os = useDesktopOs();
  return (
    <span className="lp-dl-alt" data-os={os ?? 'any'}>
      <a href={allHref}>{label}</a>
    </span>
  );
}
