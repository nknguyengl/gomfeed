'use client';

import { useEffect } from 'react';

import { downloadTarget, statsPlace, type StatsPlace } from './download-target';
import type { Capture } from './posthog-client';

/** A click on a download, or a copy of an install command. */
export interface DownloadClick {
  target: 'mac' | 'windows' | 'cli';
  place?: StatsPlace;
  /** The system of a copied install command. */
  os?: 'mac' | 'windows';
}

/** PostHog's capture once it has loaded; clicks before that wait in `queue`. Unset while counting is off. */
let capture: Capture | undefined;
let queue: Parameters<Capture>[] | undefined;
/** Loads PostHog now instead of when the page is idle, so a click soon after opening is not lost. */
let startNow: (() => void) | undefined;

/** What the browser says about being counted: Do Not Track or Global Privacy Control turns it off. */
interface PrivacySignals {
  doNotTrack?: string | null;
  globalPrivacyControl?: boolean;
}

/** Whether this browser may be counted: not when it asks sites not to track it. */
export function countingAllowed(nav: PrivacySignals, win: { doNotTrack?: string | null }): boolean {
  const dnt = nav.doNotTrack ?? win.doNotTrack;
  return dnt !== '1' && dnt !== 'yes' && nav.globalPrivacyControl !== true;
}

/** Counts a download click. Does nothing on a build without the key or in a browser that opted out. */
export function trackDownload(click: DownloadClick): void {
  const args: Parameters<Capture> = [
    'download_clicked',
    { ...click, locale: document.documentElement.lang || undefined },
    // The click usually leaves the page; a beacon still gets out.
    { transport: 'sendBeacon' },
  ];
  if (capture) return capture(...args);
  if (!queue) return;
  queue.push(args);
  startNow?.();
}

/** A click anywhere on the page that lands on a Mac or Windows download link. */
function onClick(event: MouseEvent): void {
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement)) return;
  const target = downloadTarget(link.href);
  if (target) trackDownload({ target, place: statsPlace(link) });
}

/** Loads PostHog once the page is idle, then sends the clicks that waited. */
async function start(key: string, hideQuery: boolean): Promise<void> {
  const { startPostHog } = await import('./posthog-client');
  capture = startPostHog(key, hideQuery);
  for (const args of queue ?? []) capture(...args);
  queue = undefined;
}

/** Runs `task` once the page has nothing else to do, so counting never slows the first paint. */
function whenIdle(task: () => void): () => void {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(task, { timeout: 4000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = setTimeout(task, 1500);
  return () => clearTimeout(id);
}

/**
 * gomfeed.com's visit and download counts. Only the site's own build has the key; without it, or
 * in a browser that asks not to be tracked, no PostHog code loads and nothing is sent. `hideQuery`
 * is for pages that keep what the visitor does in their address.
 */
export function SiteStats({ hideQuery = false }: { hideQuery?: boolean }) {
  useEffect(() => {
    if (!process.env.NEXT_PUBLIC_STATS_KEY) return;
    const key = process.env.NEXT_PUBLIC_STATS_KEY;
    if (!countingAllowed(navigator as Navigator & PrivacySignals, window as Window & PrivacySignals)) return;
    queue ??= [];
    document.addEventListener('click', onClick, true);
    let cancel = () => {};
    let begun = false;
    const begin = () => {
      if (begun) return;
      begun = true;
      cancel();
      startNow = undefined;
      void start(key, hideQuery).catch(() => {});
    };
    startNow = begin;
    cancel = whenIdle(begin);
    return () => {
      cancel();
      startNow = undefined;
      document.removeEventListener('click', onClick, true);
    };
  }, [hideQuery]);
  return null;
}
