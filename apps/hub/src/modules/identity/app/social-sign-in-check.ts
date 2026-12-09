import { APIError } from 'better-auth/api';

/** The places a social sign-in may send the browser back to. */
const REDIRECT_FIELDS = ['callbackURL', 'newUserCallbackURL', 'errorCallbackURL'] as const;

/** A path on the same origin, or a URL on one of `origins`. */
function allowedRedirect(value: unknown, origins: readonly string[]): boolean {
  if (typeof value !== 'string' || /[\u0000-\u001f\\]/.test(value)) return false;
  if (value.startsWith('/')) return !value.startsWith('//');
  return URL.canParse(value) && origins.includes(new URL(value).origin);
}

/**
 * `POST /sign-in/social` request check, before better-auth writes the OAuth state: each redirect
 * stays on the app's origins (checked here too, whatever better-auth checks), and no
 * `additionalData` is sent, since a signup carries nothing besides the account.
 */
export function checkSocialSignIn(body: unknown, origins: readonly string[]): void {
  const fields = (body ?? {}) as Record<string, unknown>;
  for (const name of REDIRECT_FIELDS) {
    if (fields[name] !== undefined && !allowedRedirect(fields[name], origins)) {
      throw new APIError('FORBIDDEN', { message: `Invalid ${name}`, code: 'INVALID_CALLBACK_URL' });
    }
  }
  const data = fields.additionalData;
  if (data === undefined || data === null) return;
  if (typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length > 0) {
    throw new APIError('BAD_REQUEST', { message: 'Unexpected sign-in data', code: 'INVALID_SIGNUP_DATA' });
  }
}
