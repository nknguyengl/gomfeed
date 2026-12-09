import type { AgentStatus } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { EmptyPreview, PreviewRow } from '@/components/app/empty-preview';
import { StatusBadge } from '@/components/app/status-badge';
import { AGENT_STATUS_TONE } from '@/lib/status-tone';

const SAMPLES = [
  { key: 'a', status: 'online' },
  { key: 'b', status: 'offline' },
] as const satisfies readonly { key: string; status: AgentStatus }[];

/** Sample machines laid out like the agents table: host, owner and status. */
export function AgentsPreview() {
  const t = useTranslations('agents');
  return (
    <EmptyPreview caption={t('preview.caption')}>
      {SAMPLES.map((sample) => (
        <PreviewRow key={sample.key} className="flex-row items-center gap-3">
          <span className="min-w-0 flex-1 truncate font-mono text-sm">{t(`preview.rows.${sample.key}.host`)}</span>
          <span className="text-muted-foreground text-xs">{t(`preview.rows.${sample.key}.owner`)}</span>
          <StatusBadge tone={AGENT_STATUS_TONE[sample.status]}>{t(`status.${sample.status}`)}</StatusBadge>
        </PreviewRow>
      ))}
    </EmptyPreview>
  );
}
