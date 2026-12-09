'use client';

import { useTranslations } from 'next-intl';

import { useErrorText } from '@/lib/error-text';

/** An error code in a table cell: the short label, with the sentence and the raw code in its tooltip. */
export function ErrorCell({ code }: { code: string }) {
  const t = useTranslations('errors');
  const { short, text } = useErrorText()(code);
  return (
    <span title={`${text} ${t('code', { code })}`} className="text-destructive block truncate text-xs">
      {short}
    </span>
  );
}
