'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { FilterPills } from '@/components/app/filter-pills';
import { Segmented } from '@/components/app/segmented';

const SINCE = ['24h', '7d', '30d', 'all'] as const;
const BACKENDS = ['public', 'account'] as const;

/** Filter pills and the segmented choice, each holding its own state. */
export function PillsExample() {
  const t = useTranslations();
  const [since, setSince] = useState<(typeof SINCE)[number]>('24h');
  return (
    <FilterPills
      aria-label={t('kit.pills.label')}
      options={SINCE.map((value) => ({ value, label: t(`states.since.${value}`) }))}
      value={since}
      onValueChange={setSince}
    />
  );
}

export function SegmentedExample() {
  const t = useTranslations('kit.segmented');
  const tr = useTranslations('sources.reads');
  const [backend, setBackend] = useState<(typeof BACKENDS)[number]>('public');
  return (
    <div className="max-w-xl">
      <Segmented
        aria-label={t('label')}
        name="kit-backend"
        options={BACKENDS.map((value) => ({ value, label: tr(value), description: t(value) }))}
        value={backend}
        onValueChange={setBackend}
      />
    </div>
  );
}
