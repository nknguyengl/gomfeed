'use client';

import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';

import { UNSEEN_REPLIES_CAP } from '@gomfeed/contracts';
import { SidebarMenuBadge } from '@/components/ui/sidebar';
import { failingSources } from '@/data/dashboard-view';
import { useHubFetcher } from '@/data/data-source-context';
import { navPendingLeadsQuery, navSourcesQuery, repliesUnseenQuery } from '@/data/queries';
import { formatCount } from '@/lib/format';
import { cn } from '@/lib/utils';

import type { NavCountKey } from './nav-config';

interface CountBadgeProps {
  count: number;
  /** The count is a floor: the list it was taken from goes on. */
  more?: boolean;
  /** What the number counts, read instead of the bare number. */
  label: string;
  tone?: 'plain' | 'err';
  /** The row also has a menu button, which takes the right edge. */
  beside: boolean;
}

/**
 * Nothing while the list loads, fails or counts zero: a badge only ever names work to do. Only one
 * of the badge and the rail dot shows at a time, so the label is read once.
 */
function CountBadge({ count, more, label, tone = 'plain', beside }: CountBadgeProps) {
  const format = useFormatter();
  if (count === 0) return null;
  return (
    <>
      {/* The icon rail hides the badge with the label; a failure still marks its icon with a dot. */}
      {tone === 'err' ? (
        <span className="bg-err ring-sidebar pointer-events-none absolute top-1 left-5.5 hidden size-2 rounded-full ring-2 group-data-[collapsible=icon]:block">
          <span className="sr-only">{label}</span>
        </span>
      ) : null}
      <SidebarMenuBadge
        className={cn(
          beside && 'right-7',
          tone === 'err' && 'bg-err-bg text-err peer-hover/menu-button:text-err peer-data-active/menu-button:text-err',
        )}
      >
        <span aria-hidden>
          {formatCount(format, count)}
          {more ? '+' : ''}
        </span>
        <span className="sr-only">{label}</span>
      </SidebarMenuBadge>
    </>
  );
}

function FailingSourcesCount({ ws, beside }: { ws: string; beside: boolean }) {
  const t = useTranslations('nav.counts');
  const { data } = useQuery(navSourcesQuery(useHubFetcher(), ws));
  const count = data ? failingSources(data.items).sources.length : 0;
  return <CountBadge count={count} label={t('failingSources', { count })} tone="err" beside={beside} />;
}

function PendingLeadsCount({ ws, beside }: { ws: string; beside: boolean }) {
  const t = useTranslations('nav.counts');
  const { data } = useQuery(navPendingLeadsQuery(useHubFetcher(), ws));
  const count = data?.items.length ?? 0;
  const more = data ? data.nextCursor !== null : false;
  return <CountBadge count={count} more={more} label={t(more ? 'pendingLeadsMore' : 'pendingLeads', { count })} beside={beside} />;
}

/** Replies nobody marked seen. The hub stops counting at its cap, so the cap reads as "99+". */
export function useUnseenReplies(ws: string): { count: number; more: boolean } {
  const count = useQuery(repliesUnseenQuery(useHubFetcher(), ws)).data?.count ?? 0;
  return count >= UNSEEN_REPLIES_CAP ? { count: UNSEEN_REPLIES_CAP - 1, more: true } : { count, more: false };
}

function UnseenRepliesCount({ ws, beside }: { ws: string; beside: boolean }) {
  const t = useTranslations('nav.counts');
  const { count, more } = useUnseenReplies(ws);
  return <CountBadge count={count} more={more} label={t(more ? 'unseenRepliesMore' : 'unseenReplies', { count })} beside={beside} />;
}

const COUNTS = { failingSources: FailingSourcesCount, pendingLeads: PendingLeadsCount, unseenReplies: UnseenRepliesCount } as const;

/** The count beside a sidebar entry, from the lists the screens read (see `navSourcesQuery`). */
export function NavCount({ kind, ws, beside }: { kind: NavCountKey; ws: string; beside: boolean }) {
  const Count = COUNTS[kind];
  return <Count ws={ws} beside={beside} />;
}
