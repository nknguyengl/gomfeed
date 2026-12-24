'use client';

import type { AgentStatus, AgentSummary, JobState } from '@gomfeed/contracts';
import { useFormatter, useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/app/status-badge';
import { formatDateTime } from '@/lib/format';
import { AGENT_STATUS_TONE, JOB_STATE_TONE, SWITCH_TONE } from '@/lib/status-tone';

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const t = useTranslations('agents.status');
  return <StatusBadge tone={AGENT_STATUS_TONE[status]}>{t(status)}</StatusBadge>;
}

/** The rest of the machine, while it lasts; the list may be a little older than its end. */
export const restOf = (agent: AgentSummary, now: number) => (agent.rest && Date.parse(agent.rest.until) > now ? agent.rest : null);

/** Until when, and why, the machine takes no work. Nothing for one that is not resting. */
export function AgentRestNote({ agent, now }: { agent: AgentSummary; now: number }) {
  const t = useTranslations('agents.rest');
  const format = useFormatter();
  const rest = restOf(agent, now);
  if (!rest) return null;
  return (
    <span data-testid="agent-rest" className="text-muted-foreground max-w-56 text-xs whitespace-normal">
      {t('note', { until: formatDateTime(format, rest.until), count: rest.accounts })}
    </span>
  );
}

/** Whether the machine's owner turned posting on; off is the default and blocks every write. */
export function AgentWritesBadge({ writes, hostname }: { writes: boolean; hostname: string }) {
  const t = useTranslations('agents.writes');
  return (
    <span className="inline-flex flex-col items-start gap-1" data-testid="agent-writes" data-writes={writes}>
      <StatusBadge tone={SWITCH_TONE[writes ? 'on' : 'off']}>{writes ? t('on') : t('off')}</StatusBadge>
      {writes ? null : (
        <span className="text-muted-foreground max-w-56 text-xs">
          {t.rich('howTo', {
            hostname,
            b: (chunks) => <span className="text-foreground font-medium">{chunks}</span>,
          })}
        </span>
      )}
    </span>
  );
}

export function JobStateBadge({ state }: { state: JobState }) {
  const t = useTranslations('agents.jobState');
  return <StatusBadge tone={JOB_STATE_TONE[state]}>{t(state)}</StatusBadge>;
}
