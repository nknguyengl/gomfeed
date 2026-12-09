import type { Channel } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { EmptyPreview, PreviewRow } from '@/components/app/empty-preview';
import { StatusBadge } from '@/components/app/status-badge';
import { SWITCH_TONE } from '@/lib/status-tone';

const SAMPLES = [
  { key: 'a', channel: 'facebook' },
  { key: 'b', channel: 'reddit' },
  { key: 'c', channel: 'threads' },
] as const satisfies readonly { key: string; channel: Channel }[];

/** Sample sources laid out like the sources table: name, channel, schedule and the switch state. */
export function SourcesPreview() {
  const t = useTranslations();
  return (
    <EmptyPreview caption={t('sources.preview.caption')}>
      {SAMPLES.map((sample) => (
        <PreviewRow key={sample.key} className="flex-row items-center gap-3">
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{t(`sources.preview.rows.${sample.key}`)}</span>
          <ChannelChip channel={sample.channel} />
          <span className="text-muted-foreground text-xs">{t('sources.preview.every')}</span>
          <StatusBadge tone={SWITCH_TONE.on}>{t('states.enabled.on')}</StatusBadge>
        </PreviewRow>
      ))}
    </EmptyPreview>
  );
}
