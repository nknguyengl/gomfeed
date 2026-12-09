'use client';

import { BUYER_ANSWER_MAX, SITE_URL_MAX, SuggestIndustryRequest } from '@gomfeed/contracts';
import { ArrowRightIcon, FileTextIcon, GlobeIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';

import { FormField } from '@/components/app/form-field';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { detectInput } from './detect-input';
import { NO_SUGGEST_PROGRESS, ResearchSteps } from './suggest-progress';

export interface BusinessInputValue {
  text: string;
  /** What the site does not say, sent with a link. */
  extra: string;
  /** What clients write when they need the business; optional, sent with a link or words alike. */
  buyerWords: string;
  /** Who writes those words without being a client; optional, sent like `buyerWords`. */
  notBuyers: string;
}

export type SuggestRequest = { url?: string; description?: string; buyerWords?: string; notBuyers?: string };

type Mode = 'link' | 'describe';

interface BusinessInputProps {
  /** False when the hub reads no links: a link alone is not enough. */
  siteReading: boolean;
  value: BusinessInputValue;
  onChange: (value: BusinessInputValue) => void;
  onSubmit: (request: SuggestRequest) => void;
  /** Why the last research failed, above the field. */
  alert?: ReactNode;
}

/**
 * A link field first, for a website or a fanpage, with describing the business in words one click
 * away; either way the text says which it was taken for. Beside it, the research steps it will run.
 */
export function BusinessInput({ siteReading, value, onChange, onSubmit, alert }: BusinessInputProps) {
  const t = useTranslations('onboarding.input');
  const tp = useTranslations('onboarding.plan');
  const [error, setError] = useState<string>();
  const [extraOpen, setExtraOpen] = useState(value.extra !== '');
  // Words typed before, or a hub that reads no links, start in the description.
  const [mode, setMode] = useState<Mode>(() => (!siteReading || (value.text.trim() && detectInput(value.text).kind === 'text') ? 'describe' : 'link'));
  const linkRef = useRef<HTMLInputElement>(null);
  const describeRef = useRef<HTMLTextAreaElement>(null);
  const switched = useRef(false);
  const detected = detectInput(value.text);
  const link = detected.kind !== 'text';
  const edit = (patch: Partial<BusinessInputValue>) => onChange({ ...value, ...patch });

  // The field the member switched to takes the focus; on the first render nothing moves it.
  useEffect(() => {
    if (!switched.current) return;
    (mode === 'link' ? linkRef : describeRef).current?.focus();
  }, [mode]);

  const switchTo = (next: Mode) => {
    switched.current = true;
    setError(undefined);
    // The text stays: it is still read as a link or as words, whichever field holds it.
    setMode(next);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.text.trim()) return setError(t('required'));
    if (link && !siteReading) return setError(t('noReading'));
    if (link && detected.url.length > SITE_URL_MAX) return setError(t('tooLong', { max: SITE_URL_MAX }));
    const answers = { buyerWords: value.buyerWords.trim(), notBuyers: value.notBuyers.trim() };
    const checked = SuggestIndustryRequest.safeParse(
      link ? { url: detected.url, description: value.extra.trim(), ...answers } : { description: value.text.trim(), ...answers },
    );
    if (!checked.success) return setError(t('tooShort'));
    setError(undefined);
    // Only what was given goes out: a blank answer is left out, as if never asked.
    const { url, description, buyerWords, notBuyers } = checked.data;
    onSubmit({ ...(url ? { url } : {}), ...(description ? { description } : {}), ...(buyerWords ? { buyerWords } : {}), ...(notBuyers ? { notBuyers } : {}) });
  };

  const onText = (text: string) => {
    edit({ text });
    setError(undefined);
  };
  const detectedLine =
    detected.kind === 'site' ? t('willReadSite', { host: detected.host }) : detected.kind === 'fanpage' ? t('willReadFanpage', { host: detected.host }) : t('willDescribe');
  const submitButton = (
    <Button type="submit">
      {t('submit')}
      <ArrowRightIcon data-icon="inline-end" aria-hidden />
    </Button>
  );

  return (
    <form className="flex flex-col gap-7" onSubmit={submit} noValidate>
      {alert}
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <Card className="gap-4 p-5">
          {mode === 'link' ? (
            <FormField label={t('label')} error={error}>
              {(control) => (
                <div className="flex flex-wrap items-start gap-2">
                  <Input
                    {...control}
                    ref={linkRef}
                    className="min-w-0 flex-1 basis-56"
                    maxLength={1000}
                    autoComplete="url"
                    placeholder={t('linkPlaceholder')}
                    value={value.text}
                    onChange={(e) => onText(e.target.value)}
                  />
                  {submitButton}
                </div>
              )}
            </FormField>
          ) : (
            <FormField label={t('describeLabel')} error={error} description={siteReading ? undefined : t('noReading')}>
              {(control) => (
                <Textarea
                  {...control}
                  ref={describeRef}
                  rows={4}
                  maxLength={1000}
                  placeholder={t('describePlaceholder')}
                  value={value.text}
                  onChange={(e) => onText(e.target.value)}
                />
              )}
            </FormField>
          )}
          {value.text.trim() ? (
            <p className="text-muted-foreground flex items-center gap-2 text-sm" aria-live="polite">
              {link ? <GlobeIcon aria-hidden className="size-4" /> : <FileTextIcon aria-hidden className="size-4" />}
              {detectedLine}
            </p>
          ) : mode === 'link' ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-muted-foreground text-sm">{t('examples')}</span>
              {[t('exampleSite'), t('exampleFanpage')].map((example) => (
                <Button key={example} type="button" variant="outline" onClick={() => onText(example)}>
                  {example}
                </Button>
              ))}
            </div>
          ) : null}
          {link ? (
            extraOpen ? (
              <FormField label={t('extra')}>
                {(control) => (
                  <Textarea {...control} rows={3} maxLength={900} placeholder={t('extraHint')} value={value.extra} onChange={(e) => edit({ extra: e.target.value })} />
                )}
              </FormField>
            ) : (
              <div>
                <Button type="button" variant="ghost" className="text-link -ml-2" onClick={() => setExtraOpen(true)}>
                  {t('extraOpen')}
                </Button>
              </div>
            )
          ) : null}
          <FormField label={t('buyerWords')}>
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                maxLength={BUYER_ANSWER_MAX}
                placeholder={t('buyerWordsPlaceholder')}
                value={value.buyerWords}
                onChange={(e) => edit({ buyerWords: e.target.value })}
              />
            )}
          </FormField>
          <FormField label={t('notBuyers')}>
            {(control) => (
              <Textarea
                {...control}
                rows={2}
                maxLength={BUYER_ANSWER_MAX}
                placeholder={t('notBuyersPlaceholder')}
                value={value.notBuyers}
                onChange={(e) => edit({ notBuyers: e.target.value })}
              />
            )}
          </FormField>
          {mode === 'describe' || siteReading ? (
            <div className="flex flex-wrap items-center justify-end gap-2">
              {siteReading ? (
                <Button type="button" variant="ghost" className="mr-auto -ml-2" onClick={() => switchTo(mode === 'link' ? 'describe' : 'link')}>
                  {mode === 'link' ? t('toDescribe') : t('toLink')}
                </Button>
              ) : null}
              {mode === 'describe' ? submitButton : null}
            </div>
          ) : null}
        </Card>
        <Card className="bg-muted/60 gap-3.5 p-5 shadow-none sm:p-6">
          <h2 id="onboarding-plan-title" className="text-h2 font-semibold">
            {tp('title')}
          </h2>
          <ResearchSteps state={NO_SUGGEST_PROGRESS} link={mode === 'link'} preview labelledBy="onboarding-plan-title" />
          <p className="text-muted-foreground text-sm">{tp('hint')}</p>
        </Card>
      </div>
    </form>
  );
}
