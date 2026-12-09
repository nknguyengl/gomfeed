import { isErrorCode } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

/** An error code in the reader's words: a label for a pill, a sentence saying what to do, and the code itself for a report. */
export interface ErrorText {
  short: string;
  text: string;
  code: string | null;
}

/**
 * Words for an error code from the hub, the agent or a source run. A code this build does not know
 * yet gets a generic sentence; the raw code is only for a tooltip or a "code:" line, never the text.
 */
export function useErrorText(): (code: string | null | undefined) => ErrorText {
  const t = useTranslations('errors');
  return useCallback(
    (code: string | null | undefined) => {
      if (code && isErrorCode(code)) return { short: t(`codes.${code}.short`), text: t(`codes.${code}.text`), code };
      return { short: t('other.short'), text: t('other.text'), code: code || null };
    },
    [t],
  );
}
