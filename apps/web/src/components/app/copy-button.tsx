'use client';

import { CheckIcon, CopyIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';

/**
 * Copies `text` to the clipboard; the label reads "Copied" once it worked. A function is called on
 * click, for text that only the browser can build (an absolute link to this origin).
 */
/** `size="sm"` only for a row action inside a table, like every other button there. */
export function CopyButton({ text, label, size }: { text: string | (() => string); label: string; size?: 'sm' }) {
  const t = useTranslations('common');
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      onClick={() => {
        void navigator.clipboard.writeText(typeof text === 'function' ? text() : text).then(
          () => setCopied(true),
          () => setCopied(false),
        );
      }}
    >
      {copied ? <CheckIcon data-icon="inline-start" aria-hidden /> : <CopyIcon data-icon="inline-start" aria-hidden />}
      {copied ? t('copied') : label}
    </Button>
  );
}
