'use client';

import type { CompanyDraft, SiteRead } from '@gomfeed/contracts';
import { CircleCheckIcon, CircleDashedIcon, CircleXIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { Badge } from '@/components/reui/badge';
import { Card } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import type { SuggestStep } from '@/data/hub/industries';

/** What the research has reported so far. */
export interface SuggestProgressState {
  reading: { kind: 'website' | 'facebook_page'; host: string } | null;
  read: SiteRead | null;
  thinking: boolean;
  stage: 'company' | 'industry' | 'sources' | null;
  company: CompanyDraft;
}

export const NO_SUGGEST_PROGRESS: SuggestProgressState = { reading: null, read: null, thinking: false, stage: null, company: {} };

/** The state after one more step. */
export function withStep(state: SuggestProgressState, step: SuggestStep): SuggestProgressState {
  switch (step.type) {
    case 'reading':
      return { ...state, reading: { kind: step.kind, host: step.host } };
    case 'read':
      return { ...state, read: step.read };
    case 'thinking':
      return { ...state, thinking: true };
    case 'draft':
      return { ...state, stage: step.stage, company: step.company };
  }
}

type StepState = 'done' | 'active' | 'waiting' | 'failed';

const STAGES = ['company', 'industry', 'sources'] as const;

function StepIcon({ state }: { state: StepState }) {
  if (state === 'active') return <Spinner aria-hidden className="text-primary" />;
  if (state === 'done') return <CircleCheckIcon aria-hidden className="text-success size-4" />;
  if (state === 'failed') return <CircleXIcon aria-hidden className="text-warning size-4" />;
  return <CircleDashedIcon aria-hidden className="text-muted-foreground size-4" />;
}

function Lines({ widths }: { widths: string[] }) {
  return (
    <div className="flex flex-col gap-2 pt-1" aria-hidden>
      {widths.map((width) => (
        <Skeleton key={width} className={`h-2.5 ${width}`} />
      ))}
    </div>
  );
}

interface ResearchStepsProps {
  state: SuggestProgressState;
  /** The research starts from a link: its reading is the first step. */
  link: boolean;
  /** The link could not be read: its step failed, and the research waits for a description. */
  failed?: boolean;
  /** Before the research: every step waiting, to show what it will do. */
  preview?: boolean;
  label?: string;
  labelledBy?: string;
}

const REVEAL = 'animate-in fade-in slide-in-from-top-1 duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:animate-none';

/** The research's steps, each finished one with what it found on a line under it. */
export function ResearchSteps({ state, link, failed = false, preview = false, label, labelledBy }: ResearchStepsProps) {
  const t = useTranslations('onboarding.progress');
  const { company } = state;
  const steps: { key: string; label: string; state: StepState; result?: string }[] = [];
  if (link) {
    const label = preview
      ? t('read')
      : failed
        ? t('readFailed')
        : state.read
          ? state.read.problem
            ? t('readFailed')
            : state.read.kind === 'facebook_page'
              ? t('readFanpage')
              : t('readWebsite', { pages: state.read.pages })
          : state.reading
            ? t(state.reading.kind === 'facebook_page' ? 'readingFanpage' : 'readingWebsite', { host: state.reading.host })
            : t('starting');
    steps.push({ key: 'read', label, state: preview ? 'waiting' : failed || state.read?.problem ? 'failed' : state.read ? 'done' : 'active' });
  }
  const at = preview || failed ? -1 : state.stage ? STAGES.indexOf(state.stage) : state.thinking || !link ? 0 : -1;
  const results: Record<(typeof STAGES)[number], string | undefined> = {
    company: company.services?.length ? t('resultServices', { services: company.services.join(', ') }) : company.name,
    industry: company.customers?.length ? t('resultCustomers', { customers: company.customers.join(' · ') }) : undefined,
    sources: undefined,
  };
  for (const [index, stage] of STAGES.entries()) {
    const done = index < at;
    steps.push({ key: stage, label: t(stage), state: done ? 'done' : index === at ? 'active' : 'waiting', result: done ? results[stage] : undefined });
  }

  return (
    <ol aria-label={label} aria-labelledby={labelledBy} className="flex flex-col gap-3.5">
      {steps.map((step) => (
        <li key={step.key} className="text-body flex items-start gap-3" data-state={step.state}>
          <span className="flex h-lh items-center">
            <StepIcon state={step.state} />
          </span>
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className={step.state === 'waiting' ? 'text-muted-foreground' : undefined}>{step.label}</span>
            {step.result ? <span className={`text-muted-foreground line-clamp-2 text-sm ${REVEAL}`}>{step.result}</span> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

interface SuggestProgressProps {
  state: SuggestProgressState;
  /** The research started from a link: its reading is the first step. */
  link: boolean;
  /** The link could not be read: its step failed, and the research waits for a description. */
  failed: boolean;
  /** What the member does after a failed read, under the steps. */
  fallback?: ReactNode;
}

/**
 * The research as it runs: the steps on one side, and the profile it is writing on the other,
 * each part filling in as the model writes it.
 */
export function SuggestProgress({ state, link, failed, fallback }: SuggestProgressProps) {
  const t = useTranslations('onboarding.progress');
  const tc = useTranslations('onboarding.company');
  const ti = useTranslations('onboarding.industry');
  const { company } = state;
  const customers = company.customers?.join(' · ');

  return (
    <div className="grid items-start gap-6 lg:grid-cols-2">
      <div className="flex flex-col gap-4">
        <Card className="p-5">
          <ResearchSteps state={state} link={link} failed={failed} label={t('steps')} />
        </Card>
        {fallback}
      </div>
      <Card className="gap-4 p-5" aria-live="polite" role="region" aria-labelledby="onboarding-draft-title">
        <div className="flex items-center justify-between gap-2">
          <h2 id="onboarding-draft-title" className="text-h2 font-semibold">
            {t('draft')}
          </h2>
          <Badge variant="outline">{t('draftTag')}</Badge>
        </div>
        <section className="flex flex-col gap-1.5" aria-label={tc('title')}>
          <span className="text-muted-foreground text-sm font-medium">{tc('title')}</span>
          {company.name || company.summary ? (
            <div className="flex flex-col gap-1">
              {company.name ? <strong className="text-h2">{company.name}</strong> : null}
              {company.summary ? <p className="text-body text-muted-foreground">{company.summary}</p> : null}
              {company.services?.length ? <p className="text-sm">{company.services.join(', ')}</p> : null}
            </div>
          ) : (
            <Lines widths={['w-5/12', 'w-11/12', 'w-8/12']} />
          )}
        </section>
        <section className="border-subtle flex flex-col gap-1.5 border-t pt-3.5" aria-label={ti('customersTitle')}>
          <span className="text-muted-foreground text-sm font-medium">{ti('customersTitle')}</span>
          {customers ? <p className="text-body">{customers}</p> : <Lines widths={['w-10/12', 'w-7/12']} />}
        </section>
        <section className="border-subtle flex flex-col gap-1.5 border-t pt-3.5" aria-label={t('sources')}>
          <span className="text-muted-foreground text-sm font-medium">{t('sources')}</span>
          {state.stage === 'sources' ? <p className="text-muted-foreground text-sm">{t('sourcesPending')}</p> : <Lines widths={['w-5/12']} />}
        </section>
      </Card>
    </div>
  );
}
