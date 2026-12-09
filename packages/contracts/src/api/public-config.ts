import { z } from 'zod';

/**
 * Where members ask for help (`HUB_SUPPORT_URL`): an `https:` page, such as a Facebook page or
 * group, or a `mailto:` address. No credentials in the URL; at most 500 characters.
 */
export const SupportUrl = z
  .string()
  .max(500)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    if (url.protocol === 'mailto:') return /^[^\s@/?#%,]+@[^\s@/?#%,]+\.[^\s@/?#%,]+$/.test(url.pathname);
    return url.protocol === 'https:' && url.hostname !== '' && url.username === '' && url.password === '';
  }, 'https: or mailto: url');

/** The providers an account can sign in with besides email and password. */
export const SocialProvider = z.enum(['google', 'facebook']);
export type SocialProvider = z.infer<typeof SocialProvider>;

/**
 * `GET /api/public-config`, answered without a session: what the sign-in and sign-up pages need to
 * know before anyone is signed in. Signing up is always open.
 */
export const PublicConfig = z.strictObject({
  /** The hub sends mail: password reset exists. False: its page and links are hidden. */
  mail: z.boolean(),
  /** Where to ask for help and send feedback; null hides every link to it. */
  supportUrl: SupportUrl.nullable(),
  /** The providers whose sign-in buttons the pages show; empty hides them. */
  socialProviders: z.array(SocialProvider).default([]),
});
export type PublicConfig = z.infer<typeof PublicConfig>;
