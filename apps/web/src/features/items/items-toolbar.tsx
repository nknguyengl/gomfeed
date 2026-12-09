'use client';

import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { FacetedFilter } from '@/components/data-table/data-table-faceted-filter';
import { useHubFetcher } from '@/data/data-source-context';
import { sourcesQuery } from '@/data/queries';
import { SINCE_PRESETS, type SincePreset } from '@/lib/search-params';
import { useSourceName } from '@/lib/source-display';
import type { ExtraFilterWrite } from '@/lib/use-table-extra-filters';

// "Any time" is the filter left off, so it is no choice of its own.
const SINCE_CHOICES = SINCE_PRESETS.filter((value) => value !== 'all');

/** The Items screen's own filters, as `useTableExtraFilters` shows them. */
export interface ItemsFilterValues {
  q: string;
  match: 'industry' | null;
  since: SincePreset;
  source: string | null;
}

export interface ItemsToolbarProps {
  ws: string;
  values: ItemsFilterValues;
  onChange: (patch: Partial<ItemsFilterValues>, write?: ExtraFilterWrite) => void;
}

/** Source, time range and client-match: the filters that are not columns of the table, nor the search. */
export function ItemsToolbar({ ws, values, onChange }: ItemsToolbarProps) {
  const t = useTranslations();
  const { since, match, source } = values;
  const sourceName = useSourceName();
  const sources = useQuery(sourcesQuery(useHubFetcher(), ws)).data?.items;
  const sourceOptions = (sources ?? []).map((s) => ({ value: s.id as string, label: sourceName(s) }));
  // A source from a link that is not in the list (deleted, or the list still loading) keeps a choice of its own.
  if (source && !sourceOptions.some((option) => option.value === source)) {
    sourceOptions.push({ value: source, label: sources ? t('items.toolbar.deletedSource') : t('items.toolbar.loadingSource') });
  }

  return (
    <>
      <FacetedFilter
        title={t('items.toolbar.source')}
        options={sourceOptions}
        value={source ? [source] : []}
        onValueChange={([next]) => onChange({ source: next ?? null })}
      />
      <FacetedFilter
        title={t('items.toolbar.since')}
        options={SINCE_CHOICES.map((value) => ({ value, label: t(`states.since.${value}`) }))}
        value={since === 'all' ? [] : [since]}
        onValueChange={([next]) => onChange({ since: SINCE_CHOICES.find((value) => value === next) ?? 'all' })}
      />
      <FacetedFilter
        title={t('items.toolbar.match')}
        options={[{ value: 'industry', label: t('items.toolbar.industryMatch') }]}
        value={match ? [match] : []}
        onValueChange={([next]) => onChange({ match: next === 'industry' ? 'industry' : null })}
      />
    </>
  );
}
