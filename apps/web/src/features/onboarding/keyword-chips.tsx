'use client';

import { EXCLUDE_KEYWORD_MIN_WORDS } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { TagInput } from '@/components/app/tag-input';

/** Which list the chips edit: the words that bring a post in, or the ones that keep it out. */
export type KeywordChipsKind = 'keywords' | 'excludeKeywords';

/** Keyword chips: each removable, a new one added from the field. */
export function KeywordChips({ keywords, onChange, kind = 'keywords' }: { keywords: readonly string[]; onChange: (keywords: string[]) => void; kind?: KeywordChipsKind }) {
  const t = useTranslations(`onboarding.${kind}`);
  const tForms = useTranslations('forms');
  return (
    <TagInput
      values={keywords}
      onChange={onChange}
      max={50}
      maxLength={60}
      minLength={2}
      minWords={kind === 'excludeKeywords' ? EXCLUDE_KEYWORD_MIN_WORDS : 1}
      separators={/[\n,]/}
      labels={{
        list: t('title'),
        add: t('add'),
        addButton: t('addButton'),
        remove: (keyword) => t('remove', { keyword }),
        none: t('none'),
        tooFewWords: tForms('excludeTooFewWords', { count: EXCLUDE_KEYWORD_MIN_WORDS }),
      }}
    />
  );
}
