'use client';

import { RotateCwIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';

/** Reads an audited list again; it is read once when the screen opens and only again from here. */
export function ReloadButton({ onReload, pending }: { onReload: () => void; pending: boolean }) {
  const t = useTranslations('admin');
  return (
    <Button variant="outline" onClick={onReload} loading={pending}>
      <RotateCwIcon data-icon="inline-start" aria-hidden />
      {t('reload')}
    </Button>
  );
}
