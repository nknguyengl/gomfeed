import type pg from 'pg';
import { createAuth } from './auth.ts';

/** A link that resets a password works for an hour, once. */
export const RESET_PASSWORD_TTL_SECONDS = 60 * 60;

/**
 * How a reset token behaves, with or without mail: a token from the mail and one an operator
 * issued (`hub system users reset-link`) are taken by the same route under the same rules.
 */
export const PASSWORD_RESET_OPTIONS = {
  // better-auth keeps other sessions by default: one stolen before the reset would live on.
  revokeSessionsOnPasswordReset: true,
  resetPasswordTokenExpiresIn: RESET_PASSWORD_TTL_SECONDS,
} as const;

export interface IssuedResetToken {
  /** Secret: the reset link carries it; never logged or audited. */
  token: string;
  /** No later than when the hub stops taking it. */
  expiresAt: Date;
}

export interface ResetTokenAuth {
  /** BETTER_AUTH_SECRET of the hub that will take the token. */
  secret: string;
  /** BETTER_AUTH_URL of that hub. */
  baseURL: string;
}

/**
 * Issues reset tokens through better-auth's own reset request, on an instance of its own whose
 * reset "mail" hands the token back instead of sending it: the token is stored exactly as one the
 * mail flow stores, so the hub's `/reset-password` route takes it whether or not the hub has mail.
 * Returns null for an email with no account.
 */
export function createResetTokenIssuer(pool: pg.Pool, settings: ResetTokenAuth): (email: string) => Promise<IssuedResetToken | null> {
  const issued = new Map<string, string>();
  const auth = createAuth(pool, {
    secret: settings.secret,
    baseURL: settings.baseURL,
    extend: {
      emailAndPassword: {
        enabled: true,
        ...PASSWORD_RESET_OPTIONS,
        sendResetPassword: async ({ user, token }) => {
          issued.set(user.email.toLowerCase(), token);
        },
      },
    },
  });
  return async (email) => {
    const key = email.toLowerCase();
    issued.delete(key);
    // Taken before the request, so the stated expiry is never later than the stored one.
    const expiresAt = new Date(Date.now() + RESET_PASSWORD_TTL_SECONDS * 1000);
    await auth.api.requestPasswordReset({ body: { email } });
    const token = issued.get(key);
    issued.delete(key);
    return token ? { token, expiresAt } : null;
  };
}
