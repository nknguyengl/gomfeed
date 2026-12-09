'use client';

import { useQuery } from '@tanstack/react-query';
import { useLocale } from 'next-intl';
import { useMemo } from 'react';

import { useHubFetcher } from '@/data/data-source-context';
import { systemIndustriesQuery } from '@/data/queries';

/** The approved industries, the choices of a filter by industry; the first 100 by name. */
const APPROVED = { page: 1, perPage: 100, sort: 'nameVi.asc', status: 'approved' } as const;

/**
 * Industry choices for a select, named in the reader's language. `searchable`: only the ones the
 * group finder searches, those some workspace is on and the priority ones.
 */
export function useIndustryOptions({ searchable = false }: { searchable?: boolean } = {}): { value: string; label: string }[] {
  const locale = useLocale();
  const { data } = useQuery(systemIndustriesQuery(useHubFetcher(), APPROVED));
  return useMemo(
    () =>
      (data?.items ?? [])
        .filter((industry) => !searchable || industry.workspaces > 0 || industry.priority)
        .map((industry) => ({ value: industry.id, label: locale === 'en' ? industry.nameEn : industry.nameVi })),
    [data, locale, searchable],
  );
}
