'use client';

import type { AgentSummary } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { OS_NAMES } from '@/lib/agent-display';
import { RelativeTime } from '@/components/app/relative-time';
import { TONE_CLASS } from '@/components/app/status-badge';
import { Badge } from '@/components/reui/badge';

import { AgentRestNote, AgentStatusBadge } from './agent-badges';

/** The agent's version, marked once it is below the version the hub still gives jobs to. */
export function AgentVersion({ agent, minVersion }: { agent: AgentSummary; minVersion: string }) {
  const t = useTranslations('agents');
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      <code className="font-mono text-xs">{agent.version}</code>
      {agent.outdated && agent.status !== 'revoked' ? (
        <Badge variant="secondary" className={TONE_CLASS.warn} title={t('outdatedHint', { minVersion })}>
          {t('outdated')}
        </Badge>
      ) : null}
    </span>
  );
}

export interface AgentCardProps {
  agent: AgentSummary;
  now: number;
  minVersion: string;
  /** Rotate and Revoke, or Delete once revoked; nothing for a member who cannot manage agents. */
  actions: ReactNode;
}

/** An agent on a narrow screen, top to bottom: its machine, whether it is connected, its version, when it was last seen, then the actions. */
export function AgentCard({ agent, now, minVersion, actions }: AgentCardProps) {
  const t = useTranslations('agents');
  return (
    <article aria-label={agent.hostname} className="flex flex-col gap-2.5">
      <span className="flex min-w-0 items-baseline gap-1.5">
        <b className="truncate text-sm font-semibold">{agent.hostname}</b>
        <span className="text-muted-foreground text-xs">{OS_NAMES[agent.os]}</span>
      </span>
      <div className="flex flex-wrap items-center gap-2">
        <AgentStatusBadge status={agent.status} />
        <AgentVersion agent={agent} minVersion={minVersion} />
      </div>
      <AgentRestNote agent={agent} now={now} />
      <p className="text-muted-foreground flex items-center gap-1 text-xs">
        {t('card.lastSeen')} <RelativeTime at={agent.lastSeenAt} now={now} />
      </p>
      {actions}
    </article>
  );
}
