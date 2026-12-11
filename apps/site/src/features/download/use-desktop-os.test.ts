import { describe, expect, it } from 'vitest';

import { ANDROID_CHROME, MAC_SAFARI, WINDOWS_EDGE } from '../../test/browser';
import { browserDesktopOs } from './use-desktop-os';

describe('browserDesktopOs', () => {
  it('reads the system from the user agent', () => {
    expect(browserDesktopOs({ userAgent: MAC_SAFARI, maxTouchPoints: 0 })).toBe('mac');
    expect(browserDesktopOs({ userAgent: WINDOWS_EDGE, maxTouchPoints: 0 })).toBe('windows');
    expect(browserDesktopOs({ userAgent: ANDROID_CHROME, maxTouchPoints: 5 })).toBeUndefined();
    expect(browserDesktopOs({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', maxTouchPoints: 0 })).toBeUndefined();
  });

  it('trusts the platform hint over the user agent', () => {
    expect(browserDesktopOs({ userAgent: MAC_SAFARI, maxTouchPoints: 0, userAgentData: { platform: 'Windows' } })).toBe('windows');
    expect(browserDesktopOs({ userAgent: WINDOWS_EDGE, maxTouchPoints: 0, userAgentData: { platform: 'Linux' } })).toBeUndefined();
  });

  it('gives an iPad asking for the desktop site no app, though it says Macintosh', () => {
    expect(browserDesktopOs({ userAgent: MAC_SAFARI, maxTouchPoints: 5 })).toBeUndefined();
  });

  it('keeps a Mac with a touch-less trackpad a Mac', () => {
    expect(browserDesktopOs({ userAgent: MAC_SAFARI, maxTouchPoints: 1 })).toBe('mac');
  });
});
