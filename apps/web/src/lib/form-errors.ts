'use client';

import { useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { z } from 'zod';

/**
 * Translated wording for zod's generic issues in forms. Messages a contracts schema sets itself
 * (e.g. "unknown time zone") take precedence over this per-parse map.
 */
export function useFormErrorMap(): z.core.$ZodErrorMap {
  const t = useTranslations('forms');
  return useMemo<z.core.$ZodErrorMap>(
    () => (issue) => {
      if (issue.code === 'too_small' && issue.origin === 'string')
        return issue.minimum === 1 ? t('required') : t('tooShort', { min: Number(issue.minimum) });
      if (issue.code === 'too_big' && issue.origin === 'string') return t('tooLong', { max: Number(issue.maximum) });
      if (issue.code === 'invalid_format' && issue.format === 'email') return t('email');
      if (issue.code === 'too_big' && issue.origin === 'array') return t('tooMany', { max: Number(issue.maximum) });
      if (issue.code === 'too_small' && issue.origin === 'array') return issue.minimum === 1 ? t('required') : t('tooFew', { min: Number(issue.minimum) });
      // zod's own wording is English; a schema's own message still wins over this.
      return t('invalid');
    },
    [t],
  );
}
