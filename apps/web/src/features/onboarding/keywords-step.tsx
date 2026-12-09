'use client';

import type { IndustrySuggestion, SourceSuggestion } from '@gomfeed/contracts';
import { ChevronDownIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';

import { Badge } from '@/components/reui/badge';
import { Card } from '@/components/ui/card';
import { SourceChannel } from '@/features/sources/source-card';

import { KeywordChips } from './keyword-chips';
import { groupByKind } from './source-kinds';

interface KeywordsStepProps {
  keywords: readonly string[];
  onKeywords: (keywords: string[]) => void;
  excludeKeywords: readonly string[];
  onExcludeKeywords: (keywords: string[]) => void;
  /** The sources the save adds as the workspace's own: shown as a count per kind, switched on or off later on the Sources screen. */
  sources: readonly SourceSuggestion[];
  /** What the system reads for the matched industry, by kind; empty when the industry has no catalog. */
  catalogKinds?: IndustrySuggestion['catalogKinds'];
}

/**
 * The words that tell a client's post, open to edit, the exclude keywords folded under them, and
 * where the system looks in one line per kind of source.
 */
export function KeywordsStep({ keywords, onKeywords, excludeKeywords, onExcludeKeywords, sources, catalogKinds = [] }: KeywordsStepProps) {
  const t = useTranslations('onboarding.keywords');
  return (
    <div className="flex flex-col gap-5">
      <Card className="gap-3 p-5 sm:px-6" role="region" aria-labelledby="onboarding-keywords-title">
        <div className="flex flex-col gap-0.5">
          <h2 id="onboarding-keywords-title" className="text-body font-semibold">
            {t('toggle', { count: keywords.length })}
          </h2>
          <p className="text-muted-foreground text-sm">{t('hint')}</p>
        </div>
        <KeywordChips keywords={keywords} onChange={onKeywords} />
      </Card>
      <FoldedExcludeKeywords keywords={excludeKeywords} onChange={onExcludeKeywords} />
      {catalogKinds.length > 0 ? <CatalogSummary kinds={catalogKinds} /> : <SourcesSummary sources={sources} />}
    </div>
  );
}

/** The exclude keywords folded under a line with their count, editable once opened. */
function FoldedExcludeKeywords({ keywords, onChange }: { keywords: readonly string[]; onChange: (keywords: string[]) => void }) {
  const t = useTranslations('onboarding.excludeKeywords');
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <Card className="gap-0 p-5 sm:px-6">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
        className="focus-visible:focus-mark flex min-h-8 max-md:min-h-10 w-full items-center justify-between gap-4 rounded-lg text-left outline-none"
      >
        <span className="flex flex-col gap-0.5">
          <span className="text-body font-semibold">{t('toggle', { count: keywords.length })}</span>
          <span className="text-muted-foreground text-sm">{t('hint')}</span>
        </span>
        <ChevronDownIcon aria-hidden className={`size-4 flex-none transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${open ? 'rotate-180' : ''}`} />
      </button>
      <div id={listId} hidden={!open} className="border-subtle mt-3 border-t pt-3">
        {open ? <KeywordChips kind="excludeKeywords" keywords={keywords} onChange={onChange} /> : null}
      </div>
    </Card>
  );
}

/** What the system reads for the industry: one line per kind with its count, no source named. */
function CatalogSummary({ kinds }: { kinds: IndustrySuggestion['catalogKinds'] }) {
  const t = useTranslations('onboarding.sources');
  return (
    <Card className="gap-3 p-5 sm:px-6" role="region" aria-labelledby="onboarding-sources-title">
      <h2 id="onboarding-sources-title" className="text-body font-semibold">
        {t('title')}
      </h2>
      <ul className="flex flex-col gap-2">
        {kinds.map((kind) => (
          <li key={`${kind.channel}.${kind.action}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <SourceChannel source={kind} />
            <span className="text-muted-foreground">{t('count', { count: kind.count })}</span>
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground text-sm">{t('catalog')}</p>
    </Card>
  );
}

/** Where the system looks: one line per kind of source with its count, and what happens next. */
function SourcesSummary({ sources }: { sources: readonly SourceSuggestion[] }) {
  const t = useTranslations('onboarding.sources');
  return (
    <Card className="gap-3 p-5 sm:px-6" role="region" aria-labelledby="onboarding-sources-title">
      <h2 id="onboarding-sources-title" className="text-body font-semibold">
        {t('title')}
      </h2>
      {sources.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('none')}</p>
      ) : (
        <>
          <ul className="flex flex-col gap-2">
            {groupByKind(sources).map(({ key, first: source, members }) => (
              <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <SourceChannel source={source} />
                <span className="text-muted-foreground">{t('count', { count: members.length })}</span>
                {source.channel === 'facebook' && source.action === 'group' ? <Badge variant="warning-light">{t('group')}</Badge> : null}
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-sm">{t('more')}</p>
        </>
      )}
    </Card>
  );
}
