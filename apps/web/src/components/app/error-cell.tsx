'use client';

import { useErrorText } from '@/lib/error-text';

/** An error code in a table cell: the short label, with the sentence in its tooltip. */
export function ErrorCell({ code }: { code: string }) {
  const { short, text } = useErrorText()(code);
  return (
    <span title={text} className="text-destructive block truncate text-xs">
      {short}
    </span>
  );
}
