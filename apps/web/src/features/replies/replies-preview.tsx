import type { Channel } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { EmptyPreview, PreviewRow, PreviewText } from '@/components/app/empty-preview';
import { StatusBadge } from '@/components/app/status-badge';
import { REPLY_TONE } from '@/lib/status-tone';

const SAMPLES = [
  { key: 'a', channel: 'facebook' },
  { key: 'b', channel: 'threads' },
] as const satisfies readonly { key: string; channel: Channel }[];

/** Sample replies laid out like the reply cards: state, author, channel and the reply. */
export function RepliesPreview() {
  const t = useTranslations('replies');
  return (
    <EmptyPreview caption={t('preview.caption')}>
      {SAMPLES.map((sample) => (
        <PreviewRow key={sample.key}>
          <span className="flex items-center gap-2">
            <StatusBadge tone={REPLY_TONE.new}>{t('new')}</StatusBadge>
            <span className="min-w-0 truncate text-sm font-semibold">{t(`preview.rows.${sample.key}.author`)}</span>
            <ChannelChip channel={sample.channel} />
          </span>
          <PreviewText>{t(`preview.rows.${sample.key}.text`)}</PreviewText>
        </PreviewRow>
      ))}
    </EmptyPreview>
  );
}
