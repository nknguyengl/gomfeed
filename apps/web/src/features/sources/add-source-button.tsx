'use client';

import { PlusIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryStates } from 'nuqs';

import { Button } from '@/components/ui/button';
import { useCan } from '@/lib/permissions';
import { newSheetParser, viaParser } from '@/lib/search-params';

/**
 * The screen's primary action, for a member who manages sources: opens the add-source sheet, filters
 * kept. `via="account"` opens it on a kind read with an account. No plan caps the sources a
 * workspace adds itself.
 */
export function AddSourceButton({ via, label, variant }: { via?: 'account'; label?: string; variant?: 'default' | 'outline' }) {
  const t = useTranslations();
  const canManage = useCan('source:manage');
  const [, setParams] = useQueryStates({ new: newSheetParser, via: viaParser });
  if (!canManage) return null;
  return (
    <Button variant={variant} onClick={() => void setParams({ new: true, via: via ?? null })}>
      <PlusIcon data-icon="inline-start" aria-hidden />
      {label ?? t('common.addSource')}
    </Button>
  );
}
