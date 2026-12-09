import type { Channel, LeadStatus } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { EmptyPreview, PreviewRow, PreviewText } from '@/components/app/empty-preview';
import { Score } from '@/components/app/score';
import { StatusBadge } from '@/components/app/status-badge';
import { LEAD_STATUS_TONE } from '@/lib/status-tone';

const SAMPLES = [
  { key: 'a', score: 0.92, status: 'pending_approval', channel: 'facebook' },
  { key: 'b', score: 0.74, status: 'detected', channel: 'threads' },
  { key: 'c', score: 0.61, status: 'posted', channel: 'reddit' },
] as const satisfies readonly { key: string; score: number; status: LeadStatus; channel: Channel }[];

/** Sample leads laid out like the lead list: score, author, status, channel and the post. */
export function LeadsPreview() {
  const t = useTranslations();
  return (
    <EmptyPreview caption={t('leads.preview.caption')}>
      {SAMPLES.map((sample) => (
        <PreviewRow key={sample.key}>
          <span className="flex items-center gap-2">
            <Score score={sample.score} variant="bar" />
            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{t(`leads.preview.rows.${sample.key}.author`)}</span>
            <StatusBadge tone={LEAD_STATUS_TONE[sample.status]}>{t(`states.leadStatus.${sample.status}`)}</StatusBadge>
          </span>
          <ChannelChip channel={sample.channel} />
          <PreviewText>{t(`leads.preview.rows.${sample.key}.text`)}</PreviewText>
        </PreviewRow>
      ))}
    </EmptyPreview>
  );
}
