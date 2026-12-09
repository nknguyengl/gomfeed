'use client';

import type { AgentSummary, Channel } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';

import { RelativeTime } from '@/components/app/relative-time';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { agentsQuery } from '@/data/queries';
import { useChannelName } from '@/lib/source-display';

const LINK = 'text-foreground font-medium underline-offset-4 hover:underline';

export type AgentSetupState = { kind: 'none' } | { kind: 'offline'; agent: AgentSummary } | { kind: 'ready' };

/**
 * Where the workspace stands on reading with an account: no machine yet, machines that are all out
 * of touch (the one seen last stands for them), or one online, so only the account is missing.
 */
export function agentSetupState(agents: readonly AgentSummary[]): AgentSetupState {
  const live = agents.filter((agent) => agent.status !== 'revoked');
  if (live.length === 0) return { kind: 'none' };
  if (live.some((agent) => agent.status === 'online')) return { kind: 'ready' };
  const [agent] = [...live].sort((a, b) => (b.lastSeenAt ?? '').localeCompare(a.lastSeenAt ?? '')) as [AgentSummary];
  return { kind: 'offline', agent };
}

/**
 * What a source read with an account still needs when the workspace has no account of its platform:
 * the app on a computer first (the steps, then the install page), a machine back online, or the
 * account itself. Until the machines have loaded, the link to add an account.
 */
export function AgentSetupHint({ ws, channel }: { ws: string; channel: Channel }) {
  const t = useTranslations('sources.form.agentHint');
  const now = useNow();
  const name = useChannelName()(channel);
  const agents = useQuery(agentsQuery(useHubFetcher(), ws));
  const state = agents.data ? agentSetupState(agents.data.items) : { kind: 'ready' as const };
  if (state.kind === 'none') {
    return (
      <span className="flex flex-col gap-1.5">
        <span>{t('none.title')}</span>
        <ol className="list-decimal ps-5">
          <li>{t('none.steps.download')}</li>
          <li>{t('none.steps.approve')}</li>
          <li>{t('none.steps.login', { channel: name })}</li>
        </ol>
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          <Link href={`/w/${ws}/agents/enroll`} className={LINK}>
            {t('none.install')}
          </Link>
          <a href="/docs/computer-agent" target="_blank" rel="noopener" className={LINK}>
            {t('none.guide')}
          </a>
        </span>
      </span>
    );
  }
  if (state.kind === 'offline') {
    return (
      <span className="flex flex-col gap-1.5">
        <span>
          {t('offline.text', { hostname: state.agent.hostname })} <RelativeTime at={state.agent.lastSeenAt} now={now} />
        </span>
        <Link href={`/w/${ws}/agents`} className={LINK}>
          {t('offline.link')}
        </Link>
      </span>
    );
  }
  return (
    <Link href={`/w/${ws}/accounts`} className={LINK}>
      {t('ready', { channel: name })}
    </Link>
  );
}
