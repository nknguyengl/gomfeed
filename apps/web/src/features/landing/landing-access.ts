/** Where the code of this software lives; the front page links it from the bar and the footer. */
export const SOURCE_URL = 'https://github.com/nknguyengl/gomfeed';
export const LICENSE_URL = `${SOURCE_URL}/blob/main/LICENSE`;

/** Who reads the front page: a member already signed in, or a visitor, who may sign up. */
export type LandingAccess = 'app' | 'visitor';

export const landingAccess = (signedIn: boolean): LandingAccess => (signedIn ? 'app' : 'visitor');

type WayKey = 'openApp' | 'signUp' | 'signIn';
export interface WayIn {
  href: string;
  key: WayKey;
}

/**
 * The page's main way in, and the other one the bar and the footer offer beside it: a member opens
 * the app; a visitor signs up, with signing in beside it.
 */
export function waysIn(access: LandingAccess): { main: WayIn; other: WayIn | null } {
  if (access === 'app') return { main: { href: '/app', key: 'openApp' }, other: null };
  return { main: { href: '/sign-up', key: 'signUp' }, other: { href: '/login', key: 'signIn' } };
}
