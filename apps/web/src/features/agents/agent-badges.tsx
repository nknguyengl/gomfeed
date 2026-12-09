'use client';

import type { AgentStatus, JobState } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { StatusBadge } from '@/components/app/status-badge';
import { AGENT_STATUS_TONE, JOB_STATE_TONE, SWITCH_TONE } from '@/lib/status-tone';

export function AgentStatusBadge({ status }: { status: AgentStatus }) {
  const t = useTranslations('agents.status');
  return <StatusBadge tone={AGENT_STATUS_TONE[status]}>{t(status)}</StatusBadge>;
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
            code: (chunks) => <code className="font-mono">{chunks}</code>,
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
