import type { Channel } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { EmptyPreview, PreviewRow, PreviewText } from '@/components/app/empty-preview';
import { StatusBadge } from '@/components/app/status-badge';
import { POST_STATE_TONE } from '@/lib/status-tone';

const SAMPLES = [
  { key: 'a', channel: 'facebook' },
  { key: 'b', channel: 'threads' },
] as const satisfies readonly { key: string; channel: Channel }[];

/** Sample posts of unknown outcome laid out like their cards: state, account, channel and the comment. */
export function UnknownPostsPreview() {
  const t = useTranslations();
  return (
    <EmptyPreview caption={t('outreach.unknown.preview.caption')}>
      {SAMPLES.map((sample) => (
        <PreviewRow key={sample.key}>
          <span className="flex items-center gap-2">
            <StatusBadge tone={POST_STATE_TONE.unknown}>{t('states.postState.unknown')}</StatusBadge>
            <span className="min-w-0 truncate text-sm font-semibold">{t(`outreach.unknown.preview.rows.${sample.key}.account`)}</span>
            <ChannelChip channel={sample.channel} />
          </span>
          <PreviewText>{t(`outreach.unknown.preview.rows.${sample.key}.text`)}</PreviewText>
        </PreviewRow>
      ))}
    </EmptyPreview>
  );
}
