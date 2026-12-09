import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { HubError } from '@/data/hub/errors';

import { useErrorText } from './error-text';

/**
 * Text of an error a mutation or query threw. A hub refusal is told in the reader's words with its
 * code at the end for a report; the hub's own message is never shown, since it is English and may
 * name internals. Other errors keep their message, which the web wrote itself.
 */
export function useDescribeError(): (error: unknown) => string {
  const t = useTranslations('errors');
  const errorText = useErrorText();
  return useCallback(
    (error: unknown) => {
      if (!(error instanceof HubError)) return error instanceof Error && error.message ? error.message : t('unknown');
      return t('withCode', { text: errorText(error.code).text, code: error.code });
    },
    [t, errorText],
  );
}
