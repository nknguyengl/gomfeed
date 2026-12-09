'use client';

import { useTranslations } from 'next-intl';
import { createSerializer, useQueryStates } from 'nuqs';

import { FilterPills } from '@/components/app/filter-pills';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LEAD_STAGES } from '@/lib/lead-stage';
import { searchParser, stageParser } from '@/lib/search-params';

const exampleParams = { q: searchParser, stage: stageParser };
const serialize = createSerializer(exampleParams);

/** Reads and writes `q` and `stage` with the shared parsers, to try them in a browser. */
export function UrlStateExample() {
  const t = useTranslations('kit.urlState');
  const tStage = useTranslations('states.leadStage');
  const [{ q, stage }, setParams] = useQueryStates(exampleParams);
  const query = serialize({ q, stage });

  return (
    <div className="grid max-w-md grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex flex-col gap-2">
        <Label htmlFor="kit-q">{t('search')}</Label>
        <Input id="kit-q" type="search" value={q} onChange={(e) => void setParams({ q: e.target.value })} />
      </div>
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">{t('stage')}</span>
        <FilterPills
          aria-label={t('stage')}
          options={LEAD_STAGES.map((value) => ({ value, label: tStage(value) }))}
          value={stage}
          onValueChange={(next) => void setParams({ stage: next })}
        />
      </div>
      <p className="text-muted-foreground text-sm">
        {t('current')}: <code className="text-foreground font-mono text-xs">{query || t('empty')}</code>
      </p>
    </div>
  );
}
