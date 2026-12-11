import { describe, expect, it } from 'vitest';

import { detectDesktopOs, installCommand, latestAssetUrl } from './desktop-download.ts';

const MAC_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const WIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IPHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

describe('detectDesktopOs', () => {
  it('reads the platform hint first, as Chromium browsers send it', () => {
    expect(detectDesktopOs('"macOS"', WIN_UA)).toBe('mac');
    expect(detectDesktopOs('"Windows"', MAC_UA)).toBe('windows');
    expect(detectDesktopOs('"Linux"', MAC_UA)).toBeUndefined();
    expect(detectDesktopOs('"Android"', ANDROID_UA)).toBeUndefined();
  });

  it('falls back to the user agent (Safari and Firefox send no hint)', () => {
    expect(detectDesktopOs(null, MAC_UA)).toBe('mac');
    expect(detectDesktopOs(undefined, WIN_UA)).toBe('windows');
  });

  it('gives phones, tablets and other systems no app', () => {
    expect(detectDesktopOs(null, IPHONE_UA)).toBeUndefined();
    expect(detectDesktopOs(null, ANDROID_UA)).toBeUndefined();
    expect(detectDesktopOs(null, LINUX_UA)).toBeUndefined();
    expect(detectDesktopOs(null, null)).toBeUndefined();
  });
});

describe('latestAssetUrl', () => {
  it('names each file of the latest release on the release host', () => {
    expect(latestAssetUrl('mac')).toBe('https://releases.gomfeed.com/latest/download/Gomfeed-universal.dmg');
    expect(latestAssetUrl('windows')).toBe('https://releases.gomfeed.com/latest/download/Gomfeed-Setup-x64.exe');
    expect(latestAssetUrl('checksums', 'https://example.test/releases/')).toBe('https://example.test/releases/latest/download/SHA256SUMS.txt');
  });
});

describe('installCommand', () => {
  it('pipes the script of each system from the origin that serves it', () => {
    expect(installCommand('mac', 'https://gomfeed.com')).toBe('curl -fsSL https://gomfeed.com/install.sh | sh');
    expect(installCommand('windows', 'https://gomfeed.com/')).toBe('irm https://gomfeed.com/install.ps1 | iex');
  });
});
