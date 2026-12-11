'use client';

import { type Industry, type IndustryProfile, type IndustrySuggestion, type LeadSettings, SuggestIndustryRequest } from '@gomfeed/contracts';
import { useMutation } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { toast } from 'sonner';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useHubFetcher } from '@/data/data-source-context';
import { createIndustry, suggestIndustry } from '@/data/hub/industries';
import { useDescribeError } from '@/lib/describe-error';

/** The industry's name in the reader's language. */
export const industryName = (industry: Pick<IndustryProfile, 'nameVi' | 'nameEn'>, locale: string) => (locale === 'vi' ? industry.nameVi : industry.nameEn);

interface IndustryPickerProps {
  ws: string;
  /** The industry the form holds now; null until the workspace confirms one. */
  current: Industry | null;
  canEdit: boolean;
  /** What the description starts from: the services the workspace already wrote. */
  initialDescription: string;
  /** A catalog industry was picked; the form keeps it until the member saves. */
  onPick: (industry: Industry) => void;
  /** A new industry was created and made the workspace's industry; the hub answered the settings. */
  onCreated: (settings: LeadSettings) => void;
}

/**
 * The workspace's industry and, for a member who may configure leads (on any plan), a suggestion
 * from what they sell: a catalog industry to use, or a new one, which joins the catalog at once.
 */
export function IndustryPicker({ ws, current, canEdit, initialDescription, onPick, onCreated }: IndustryPickerProps) {
  const t = useTranslations('settings.topics.industry');
  const locale = useLocale();
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const [description, setDescription] = useState(initialDescription);
  const [tooShort, setTooShort] = useState(false);
  const [suggestion, setSuggestion] = useState<IndustrySuggestion | null>(null);
  const titleId = useId();

  const suggest = useMutation({
    mutationFn: (text: string) => suggestIndustry(fetcher, ws, { description: text }),
    onSuccess: setSuggestion,
  });
  const create = useMutation({
    mutationFn: (profile: IndustryProfile) => createIndustry(fetcher, ws, profile),
    onSuccess: (settings) => {
      setSuggestion(null);
      onCreated(settings);
      toast(t('created'));
    },
  });

  const ask = () => {
    const checked = SuggestIndustryRequest.safeParse({ description });
    setTooShort(!checked.success);
    if (checked.success && checked.data.description) suggest.mutate(checked.data.description);
  };

  const failure = suggest.error ?? create.error;
  const shown = suggestion?.match ?? suggestion?.proposal ?? null;
  // The lead definition is written in English for scoring: a Vietnamese seller reads the Vietnamese summary, or nothing.
  const leadText = locale === 'vi' ? suggestion?.leadSummaryVi : shown?.leadDefinition;

  return (
    <section className="flex flex-col gap-3" aria-labelledby={titleId}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={titleId} className="text-h2 font-semibold tracking-tight">
          {t('title')}
        </h2>
      </div>
      {current ? (
        <span className="text-sm font-medium">{industryName(current, locale)}</span>
      ) : (
        <p className="text-muted-foreground text-sm" role="status">
          {t('none')}
        </p>
      )}
      {canEdit ? (
        <div className="flex flex-col gap-3">
          {failure ? <ErrorAlert error={failure} /> : null}
          <FormField label={t('description')} error={tooShort ? t('tooShort') : undefined} description={t('descriptionHint')}>
            {(control) => <Textarea {...control} rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />}
          </FormField>
          <div>
            <Button type="button" variant="outline" loading={suggest.isPending} onClick={ask}>
              {suggest.isPending ? t('suggesting') : t('suggest')}
            </Button>
          </div>
          {suggestion && shown ? (
            <div className="border-subtle flex flex-col gap-2 rounded-lg border p-3" role="region" aria-label={suggestion.match ? t('matchTitle') : t('proposalTitle')}>
              <span className="text-muted-foreground text-xs">{suggestion.match ? t('matchTitle') : t('proposalTitle')}</span>
              <span className="text-sm font-medium">{industryName(shown, locale)}</span>
              {suggestion.reason ? <p className="text-sm">{suggestion.reason}</p> : null}
              {leadText ? (
                <p className="text-muted-foreground text-xs">
                  {t('leadDefinition')}: {leadText}
                </p>
              ) : null}
              <div>
                {suggestion.match ? (
                  <Button
                    type="button"
                    onClick={() => {
                      if (!suggestion.match) return;
                      onPick(suggestion.match);
                      setSuggestion(null);
                      toast(t('picked'));
                    }}
                  >
                    {t('use')}
                  </Button>
                ) : (
                  <Button type="button" loading={create.isPending} onClick={() => suggestion.proposal && create.mutate(suggestion.proposal)}>
                    {t('create')}
                  </Button>
                )}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
