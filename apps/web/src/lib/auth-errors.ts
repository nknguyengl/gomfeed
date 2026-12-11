import { codeForStatus, HubError } from '@/data/hub/errors';

/**
 * The better-auth refusal codes the web tells in words of their own (`auth.errors.*`), shared by
 * the sign-in forms and the member and invitation calls. Any other code is told by its status,
 * like a hub error. `TOO_MANY_REQUESTS` is the web's own name for better-auth's 429, which carries
 * no code.
 */
export const AUTH_ERROR_CODES = [
  'USER_ALREADY_EXISTS',
  'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
  'INVALID_EMAIL_OR_PASSWORD',
  'INVALID_EMAIL',
  'PASSWORD_TOO_SHORT',
  'PASSWORD_TOO_LONG',
  'INVALID_TOKEN',
  'TOKEN_EXPIRED',
  'TOO_MANY_REQUESTS',
  'USER_IS_ALREADY_A_MEMBER_OF_THIS_ORGANIZATION',
  'USER_IS_ALREADY_INVITED_TO_THIS_ORGANIZATION',
  'INVITATION_NOT_FOUND',
  'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION',
  'ORGANIZATION_ALREADY_EXISTS',
  'ORGANIZATION_SLUG_ALREADY_TAKEN',
  'ORGANIZATION_MEMBERSHIP_LIMIT_REACHED',
  'INVITATION_LIMIT_REACHED',
  'YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER',
] as const;
export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

const isAuthErrorCode = (code: string | undefined): code is AuthErrorCode => (AUTH_ERROR_CODES as readonly (string | undefined)[]).includes(code);

/** What better-auth answers in `{ error }`. */
export interface BetterAuthError {
  status: number;
  statusText?: string;
  code?: string;
  message?: string;
}

/**
 * A better-auth refusal as the HubError the hub API throws, so screens describe both the same way,
 * keeping better-auth's own code when the web has words for it.
 */
export class AuthError extends HubError {
  /** better-auth's code, when it is one of `AUTH_ERROR_CODES`. */
  readonly authCode: AuthErrorCode | null;

  constructor(error: BetterAuthError, fallback: string) {
    super(error.status, codeForStatus(error.status, error.code), error.message || error.statusText || fallback);
    this.name = 'AuthError';
    // better-auth's rate limiter answers 429 without a code.
    const authCode = error.status === 429 ? 'TOO_MANY_REQUESTS' : error.code;
    this.authCode = isAuthErrorCode(authCode) ? authCode : null;
  }
}
