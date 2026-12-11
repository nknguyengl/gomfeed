import { afterEach } from 'vitest';

import type { BrowserFacts } from '../features/download/use-desktop-os';

const KEYS = ['userAgent', 'maxTouchPoints', 'userAgentData'] as const;

/** Makes jsdom's navigator report another browser until the test ends. */
export function browseAs(facts: Partial<BrowserFacts>) {
  for (const key of KEYS) {
    Object.defineProperty(navigator, key, { configurable: true, get: () => facts[key] ?? (key === 'maxTouchPoints' ? 0 : key === 'userAgent' ? '' : undefined) });
  }
}

afterEach(() => {
  // Back to jsdom's own values, which live on Navigator.prototype.
  for (const key of KEYS) delete (navigator as unknown as Record<string, unknown>)[key];
});

export const MAC_SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
export const WINDOWS_EDGE = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0';
export const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
