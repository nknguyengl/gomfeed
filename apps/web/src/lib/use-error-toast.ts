'use client';

import { useTranslations } from 'next-intl';
import { useCallback } from 'react';
import { toast } from 'sonner';

import { useErrorDetailsText } from '@/components/app/error-details';

import { errorDetailsOf, useDescribeError } from './describe-error';

/**
 * Tells a failed action in a toast: `text`, or the error's plain sentence, never its code. A toast
 * is gone in seconds, so its details are not shown; its action copies them for a report.
 */
export function useErrorToast(): (error: unknown, text?: string) => void {
  const t = useTranslations('errors.details');
  const describe = useDescribeError();
  const detailsText = useErrorDetailsText();
  return useCallback(
    (error: unknown, text?: string) => {
      const details = errorDetailsOf(error);
      const at = new Date();
      toast.error(text ?? describe(error), {
        ...(details
          ? {
              action: {
                label: t('copy'),
                // The toast closes on the click, so a second toast says whether the copy worked.
                onClick: () =>
                  void navigator.clipboard.writeText(detailsText(details, at)).then(
                    () => toast.success(t('copied')),
                    () => toast.error(t('copyFailed')),
                  ),
              },
            }
          : {}),
      });
    },
    [t, describe, detailsText],
  );
}
