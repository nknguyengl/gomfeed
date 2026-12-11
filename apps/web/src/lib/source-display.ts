import { CHANNEL_CATALOG, type Channel, type FORUM_SITES, type SocialPlatform, type Source } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import type { ChannelChipProps } from '@/components/app/channel-chip';

/** A network's name as the network spells it; brand names are not translated. */
const BRAND_NAME = {
  facebook: 'Facebook',
  threads: 'Threads',
  reddit: 'Reddit',
  x: 'X',
  instagram: 'Instagram',
  bluesky: 'Bluesky',
  youtube: 'YouTube',
  tiktok: 'TikTok',
} as const satisfies Record<Exclude<Channel, 'forum'>, string>;

/** The forums' names as they spell themselves. */
const FORUM_NAME = { otofun: 'OTOFUN', voz: 'VOZ' } as const satisfies Record<(typeof FORUM_SITES)[number], string>;

/** A channel's name: a network's own spelling ("Facebook", "YouTube"), or `forum`, the reader's word for the forums. */
export const channelName = (channel: Channel, forum: string): string => (channel === 'forum' ? forum : BRAND_NAME[channel]);

/** A social network's name as the network spells it, for an account's or a budget's `platform`. */
export const platformName = (platform: SocialPlatform): string => BRAND_NAME[platform];

/**
 * A channel's name in the reader's words: a network's own spelling, and "Diễn đàn" / "Forum" for
 * the forums, which are no single brand.
 */
export function useChannelName(): (channel: Channel) => string {
  const t = useTranslations('sourceDisplay.channels');
  return useCallback((channel: Channel) => channelName(channel, t('forum')), [t]);
}

/** Every action a channel can read; each has a word under `sourceDisplay.actions`. */
export type SourceAction = { [C in Channel]: keyof (typeof CHANNEL_CATALOG)[C] & string }[Channel];

const isCatalogAction = (channel: Channel, action: string): action is SourceAction => Object.hasOwn(CHANNEL_CATALOG[channel], action);

/** The channel chip of a source; an action the catalog no longer lists is left off. */
export function sourceChip(source: Pick<Source, 'channel' | 'action'>): ChannelChipProps {
  const known = isCatalogAction(source.channel, source.action);
  return (known ? { channel: source.channel, action: source.action } : { channel: source.channel }) as ChannelChipProps;
}

/**
 * What a source reads, from its params as the catalog names them: `r/forhire`, `"need a website"`,
 * a group slug, `@user`, a forum board (`OTOFUN #374`), a YouTube channel id, or the X timeline.
 * Null for a whole feed.
 */
export function sourceTarget(source: Pick<Source, 'params'>): string | null {
  const { sub, q, group, user, type, site, board, channel } = source.params;
  if (site && board) return `${Object.hasOwn(FORUM_NAME, site) ? FORUM_NAME[site as keyof typeof FORUM_NAME] : site} #${board}`;
  if (channel) return channel;
  if (sub) return `r/${sub}`;
  if (q) return `"${q}"`;
  if (group) return group;
  if (user) return `@${user}`;
  return type ?? null;
}

/**
 * How a source reads, in the reader's words: "Reddit · subreddit", "Facebook · nhóm",
 * "Threads · tìm kiếm". An action the catalog no longer lists leaves only the network.
 */
export function useChannelLabel(): (source: Pick<Source, 'channel' | 'action'>) => string {
  const t: (action: SourceAction) => string = useTranslations('sourceDisplay.actions');
  const channelName = useChannelName();
  return useCallback(
    ({ channel, action }: Pick<Source, 'channel' | 'action'>) =>
      isCatalogAction(channel, action) ? `${channelName(channel)} · ${t(action)}` : channelName(channel),
    [t, channelName],
  );
}

type Named = Pick<Source, 'channel' | 'action' | 'params' | 'label'>;

/**
 * The name a source goes by on its own, in a toast or a list: the name a person gave it, else the
 * network and what it reads ("Threads · \"bánh kem\"", "Reddit · r/VietNam"), else how it reads.
 */
export function useSourceName(): (source: Named) => string {
  const channelLabel = useChannelLabel();
  const channelName = useChannelName();
  return useCallback(
    (source: Named) => {
      if (source.label) return source.label;
      const target = sourceTarget(source);
      return target ? `${channelName(source.channel)} · ${target}` : channelLabel(source);
    },
    [channelLabel, channelName],
  );
}

/** What a source reads, next to a chip that already names the network: its label, else its target, else how it reads. */
export function useSourceTitle(): (source: Named) => string {
  const channelLabel = useChannelLabel();
  return useCallback((source: Named) => source.label ?? sourceTarget(source) ?? channelLabel(source), [channelLabel]);
}
