'use client';

import { LanguagesIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useTransition } from 'react';

import { Button } from '@/components/ui/button';
import { setLocale } from '@/i18n/actions';

/** Switches between Vietnamese and English; the label names the current language in that language. */
export function LocaleSwitcher() {
  const t = useTranslations('shell');
  const locale = useLocale();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const label = t('locale');

  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          await setLocale(locale === 'vi' ? 'en' : 'vi');
          router.refresh();
        })
      }
    >
      <LanguagesIcon aria-hidden />
    </Button>
  );
}
