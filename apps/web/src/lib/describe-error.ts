import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { HubError } from '@/data/hub/errors';

import { AuthError } from './auth-errors';
import { useErrorText } from './error-text';
import { UserFacingError } from './user-facing-error';

/**
 * Text of an error a mutation or query threw, in plain words only: what happened and what to do.
 * A hub refusal is told by its code, except NEED_LOGIN: a call the web makes is refused with it only when
 * the web session has ended (a social network signing an account out reaches the web as a stored job
 * code, told by `useErrorText`). A better-auth refusal the web knows by its own words, and an
 * error the web wrote for the reader (`UserFacingError`) by its message. Anything else (a browser's
 * "Failed to fetch", a zod dump, an internal `new Error`) gets the general sentence: its message is
 * not the reader's language. The code and the raw message go in `errorDetailsOf`, behind "Details".
 */
export function useDescribeError(): (error: unknown) => string {
  const t = useTranslations('errors');
  const tAuth = useTranslations('auth.errors');
  const errorText = useErrorText();
  return useCallback(
    (error: unknown) => {
      if (error instanceof AuthError && error.authCode) return tAuth(error.authCode);
      if (error instanceof HubError) return error.code === 'NEED_LOGIN' ? t('sessionEnded.text') : errorText(error.code).text;
      if (error instanceof UserFacingError) return error.message;
      return t('other.text');
    },
    [t, tAuth, errorText],
  );
}

/** What a report needs of an error, shown only behind "Details": never in the sentence itself. */
export interface ErrorDetails {
  /** The hub's error code. */
  code?: string;
  /** The HTTP status of the answer; none when the call got no answer. */
  status?: number;
  /** The raw message, in whatever language its writer used. */
  detail?: string;
}

/** Raw messages can be long (a zod dump): a report needs their start. */
const DETAIL_MAX = 300;

const clip = (text: string) => (text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}…` : text);

/**
 * The details of an error for "Details" and "Copy details": the code, the status and the raw
 * message. Undefined when there is nothing to add to the sentence: no error, or one the web wrote
 * for the reader.
 */
export function errorDetailsOf(error: unknown): ErrorDetails | undefined {
  if (error === null || error === undefined || error instanceof UserFacingError) return undefined;
  if (error instanceof HubError) {
    return {
      code: error.code,
      ...(error.status > 0 ? { status: error.status } : {}),
      ...(error.message ? { detail: clip(error.message) } : {}),
    };
  }
  if (error instanceof Error) return { detail: clip(error.message ? `${error.name}: ${error.message}` : error.name) };
  return { detail: clip(String(error)) };
}
