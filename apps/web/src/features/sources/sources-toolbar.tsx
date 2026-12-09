'use client';

import { useTranslations } from 'next-intl';

import { FacetedFilter } from '@/components/data-table/data-table-faceted-filter';
import type { ExtraFilterWrite } from '@/lib/use-table-extra-filters';
import { ENABLED_FILTERS } from '@/lib/search-params';

type EnabledFilter = (typeof ENABLED_FILTERS)[number];
// "Any state" is the filter left off, so it is no choice of its own.
const ENABLED_CHOICES = ENABLED_FILTERS.filter((value) => value !== 'any');

export interface SourcesToolbarProps {
  enabled: EnabledFilter;
  onChange: (patch: { enabled?: EnabledFilter }, options?: ExtraFilterWrite) => void;
}

/** The on/off select of the sources table. */
export function SourcesToolbar({ enabled, onChange }: SourcesToolbarProps) {
  const t = useTranslations();
  return (
    <FacetedFilter
        title={t('sources.toolbar.enabled')}
        options={ENABLED_CHOICES.map((value) => ({ value, label: t(`states.enabled.${value}`) }))}
        value={enabled === 'any' ? [] : [enabled]}
        onValueChange={([next]) => onChange({ enabled: ENABLED_CHOICES.find((value) => value === next) ?? 'any' })}
    />
  );
}
