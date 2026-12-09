import { Chakra_Petch } from 'next/font/google';

/**
 * The signal room's display face, for its titles and the hub orb only; body text and numbers keep
 * the app's own faces. Loaded with the room, not preloaded on every page.
 */
const chakraPetch = Chakra_Petch({
  subsets: ['latin', 'vietnamese'],
  weight: ['500', '600', '700'],
  variable: '--font-signal-display',
  preload: false,
});

export const signalFontVariable = chakraPetch.variable;
