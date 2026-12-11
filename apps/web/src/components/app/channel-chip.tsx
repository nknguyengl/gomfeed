import { CHANNEL_CATALOG, type Channel } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';

import { useChannelName, type SourceAction } from '@/lib/source-display';


export type ChannelAction<C extends Channel> = keyof (typeof CHANNEL_CATALOG)[C] & string;

/** A channel with, optionally, one of the read actions the catalog lists for it. */
export type ChannelChipProps = { [C in Channel]: { channel: C; action?: ChannelAction<C> } }[Channel];

/** A channel's logo and its name as the network spells it, with the read action in the reader's words when given. */
export function ChannelChip({ channel, action }: ChannelChipProps) {
  const t: (action: SourceAction) => string = useTranslations('sourceDisplay.actions');
  const channelName = useChannelName();
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm">
      <BrandLogo name={channel} />
      <span className="truncate">
        {channelName(channel)}
        {action ? <span className="text-muted-foreground"> · {t(action)}</span> : null}
      </span>
    </span>
  );
}
