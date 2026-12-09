'use client';

import type { AgentSummary, LeadCounts, SocialAccount, Source, SystemSourceSummary } from '@gomfeed/contracts';
import { ChevronDownIcon, CircleCheckIcon, CircleIcon, XIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId } from 'react';
import { toast } from 'sonner';

import { LinkButton } from '@/components/app/link-button';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { useWorkspace } from '@/providers/workspace-provider';

import { DashboardList } from './dashboard-card';
import { useGettingStartedHidden } from './getting-started-visibility';

export type StepKey = 'industry' | 'source' | 'run' | 'found' | 'agent' | 'account' | 'reply';

export interface StepFacts {
  hasIndustry: boolean;
  sources: readonly Pick<Source, 'backend' | 'lastRun'>[];
  matches: number;
  hasLead: boolean;
  agents: number;
  accounts: number;
  hasPosted: boolean;
  /** The system reads sources of the workspace's industry for it, and whether their posts came yet. */
  system?: { served: boolean; delivered: boolean };
}

/**
 * The setup steps and whether each is done, from what the workspace has. The agent step is listed
 * only once something needs one: a source read through an account, or an account to post with.
 * A member may post by hand instead of adding an account.
 */
export function gettingStartedSteps(facts: StepFacts): { key: StepKey; done: boolean }[] {
  const needsAgent = facts.accounts > 0 || facts.sources.some((s) => s.backend === 'account');
  const steps: { key: StepKey; done: boolean }[] = [
    { key: 'industry', done: facts.hasIndustry },
    { key: 'source', done: facts.sources.length > 0 || Boolean(facts.system?.served) },
    { key: 'run', done: facts.sources.some((s) => Boolean(s.lastRun?.finishedAt)) || Boolean(facts.system?.delivered) },
    { key: 'found', done: facts.matches > 0 || facts.hasLead },
  ];
  if (needsAgent) steps.push({ key: 'agent', done: facts.agents > 0 });
  // A reply posted by hand needs no account: the step is done once one is posted either way.
  steps.push({ key: 'account', done: facts.accounts > 0 || facts.hasPosted }, { key: 'reply', done: facts.hasPosted });
  return steps;
}

const stepHref = (ws: string, key: Exclude<StepKey, 'found'>) =>
  ({
    industry: `/w/${ws}/onboarding`,
    source: `/w/${ws}/sources?new=true`,
    run: `/w/${ws}/sources`,
    agent: `/w/${ws}/agents`,
    account: `/w/${ws}/accounts`,
    reply: `/w/${ws}/leads`,
  })[key];

interface GettingStartedCardProps {
  ws: string;
  sources: readonly Source[];
  agents: readonly AgentSummary[];
  accounts: readonly SocialAccount[];
  hasIndustry: boolean;
  /** Posts that match the industry. */
  matches: number;
  counts: LeadCounts;
  /** What the system reads for the industry; absent until read. */
  system?: SystemSourceSummary;
}

const REVEAL = 'duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

/**
 * The setup checklist at the top of the dashboard: only the next step, with a quiet button to where
 * it is done, and the steps so far folded into one line that opens. Gone once every step is done,
 * or once the member hides it here (the account menu brings it back).
 */
export function GettingStartedCard({ ws, sources, agents, accounts, hasIndustry, matches, counts, system }: GettingStartedCardProps) {
  const t = useTranslations('dashboard.gettingStarted');
  const titleId = useId();
  const workspace = useWorkspace();
  const [hidden, setHidden] = useGettingStartedHidden(workspace.userId, ws, workspace.gettingStartedHidden);
  const steps = gettingStartedSteps({
    hasIndustry,
    sources,
    matches,
    hasLead: counts.total > 0,
    agents: agents.length,
    accounts: accounts.length,
    hasPosted: counts.posted > 0,
    system: { served: (system?.kinds.length ?? 0) > 0, delivered: Boolean(system?.lastDeliveredAt) },
  });
  const next = steps.find((s) => !s.done)?.key;
  if (!next || hidden) return null;
  // Until a post matches, the matches would be an empty list: with posts read, the keywords are what
  // to widen; with none, the sources.
  const itemsRead = sources.reduce((sum, source) => sum + source.itemCount, 0) + (system?.lastDeliveredAt ? 1 : 0);
  const link =
    next !== 'found'
      ? { href: stepHref(ws, next), label: t(`steps.${next}.action`) }
      : itemsRead > 0
        ? { href: `/w/${ws}/settings/topics`, label: t('steps.found.addKeywords') }
        : { href: `/w/${ws}/sources?new=true`, label: t('steps.found.addSources') };
  const progress = t('progress', { done: steps.filter((s) => s.done).length, total: steps.length });
  const nextTitle = t(`steps.${next}.title`);
  const hide = () => {
    setHidden(true);
    toast(t('hidden'), { action: { label: t('undo'), onClick: () => setHidden(false) } });
  };

  return (
    <Card className="gap-0 py-0" role="region" aria-labelledby={titleId}>
      <div className="relative flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5 max-sm:pr-11">
          <h2 id={titleId} className="text-sm font-semibold">
            {t('title')}
          </h2>
          <p className="text-sm">{t('next', { step: nextTitle })}</p>
          <p className="text-muted-foreground text-xs">{t(`steps.${next}.description`)}</p>
        </div>
        <LinkButton href={link.href} variant="outline" className="self-start sm:self-center">
          {link.label}
        </LinkButton>
        <Button variant="ghost" size="icon" aria-label={t('hide')} title={t('hide')} onClick={hide} className="text-muted-foreground max-sm:absolute max-sm:top-2 max-sm:right-2 sm:-mr-2">
          <XIcon aria-hidden />
        </Button>
      </div>
      <Collapsible>
        <CollapsibleTrigger className="group/trigger hover:bg-muted/50 focus-visible:focus-mark-inset text-muted-foreground flex w-full items-center gap-2 border-t px-4 py-2.5 text-left text-xs transition-colors outline-none max-md:min-h-10">
          <span className="flex-1 tabular-nums">{progress}</span>
          <ChevronDownIcon aria-hidden className={`size-4 shrink-0 transition-transform group-data-panel-open/trigger:rotate-180 ${REVEAL}`} />
        </CollapsibleTrigger>
        <CollapsibleContent
          className={`h-(--collapsible-panel-height) overflow-hidden border-t transition-[height] data-ending-style:h-0 data-starting-style:h-0 ${REVEAL}`}
        >
          <DashboardList label={t('title')}>
            {steps.map((step) => (
              <li key={step.key} aria-current={step.key === next ? 'step' : undefined} className="flex items-center gap-3 px-4 py-2.5">
                {step.done ? (
                  <CircleCheckIcon aria-hidden className="text-success size-4 shrink-0" />
                ) : (
                  <CircleIcon aria-hidden className="text-muted-foreground size-4 shrink-0" />
                )}
                <span className={step.done ? 'text-muted-foreground text-sm' : 'text-sm'}>{t(`steps.${step.key}.title`)}</span>
                {step.done ? <span className="sr-only">{t('done')}</span> : null}
              </li>
            ))}
          </DashboardList>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
