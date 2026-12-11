'use client';

import { useSyncExternalStore } from 'react';
import { detectDesktopOs, type DesktopOs } from '@gomfeed/web-kit/desktop-download';

/** What the site reads of the browser: the platform hint Chromium browsers give scripts, and the user agent. */
export interface BrowserFacts {
  userAgent: string;
  maxTouchPoints: number;
  userAgentData?: { platform?: string };
}

/**
 * The desktop system this browser runs on. An iPad asking for the desktop site says "Macintosh"
 * like a Mac, but has a touch screen no Mac has, so it gets no app.
 */
export function browserDesktopOs(facts: BrowserFacts): DesktopOs | undefined {
  const os = detectDesktopOs(facts.userAgentData?.platform, facts.userAgent);
  return os === 'mac' && facts.maxTouchPoints > 1 ? undefined : os;
}

const never = () => () => {};

/**
 * The visitor's desktop system, or undefined on a phone, a tablet or another system. The exported
 * HTML is the same for everyone, so it is built for no system and the browser fills it in.
 */
export function useDesktopOs(): DesktopOs | undefined {
  return useSyncExternalStore(
    never,
    () => browserDesktopOs(navigator as Navigator & BrowserFacts),
    () => undefined,
  );
}
