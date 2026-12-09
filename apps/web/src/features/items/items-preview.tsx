import type { Channel } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { EmptyPreview, PreviewRow, PreviewText } from '@/components/app/empty-preview';

const SAMPLES = [
  { key: 'a', channel: 'facebook' },
  { key: 'b', channel: 'reddit' },
  { key: 'c', channel: 'threads' },
] as const satisfies readonly { key: string; channel: Channel }[];

/** Sample posts laid out like the posts table: channel, author and the text. */
export function ItemsPreview() {
  const t = useTranslations('items.preview');
  return (
    <EmptyPreview caption={t('caption')}>
      {SAMPLES.map((sample) => (
        <PreviewRow key={sample.key}>
          <span className="flex items-center gap-3">
            <ChannelChip channel={sample.channel} />
            <span className="min-w-0 truncate text-sm font-medium">{t(`rows.${sample.key}.author`)}</span>
          </span>
          <PreviewText>{t(`rows.${sample.key}.text`)}</PreviewText>
        </PreviewRow>
      ))}
    </EmptyPreview>
  );
}
