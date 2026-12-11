'use client';

import type { MarkRepliesSeen, Reply } from '@gomfeed/contracts';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCheckIcon, CheckIcon, MessageCircleReplyIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useQueryStates } from 'nuqs';
import { useState } from 'react';
import { toast } from 'sonner';

import { ChannelChip } from '@/components/app/channel-chip';
import { ErrorState } from '@/components/app/error-state';
import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { Panel, PanelFoot, PanelSection, PanelToolbar } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { StatusBadge } from '@/components/app/status-badge';
import { TableSkeleton } from '@/components/app/table-skeleton';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { markRepliesSeen } from '@/data/hub/replies';
import { repliesKey, repliesQuery } from '@/data/queries';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';
import { repliesSearchParams } from '@/lib/search-params';
import { REPLY_TONE } from '@/lib/status-tone';
import { isWebUrl } from '@/lib/web-url';
import { RepliesPreview } from './replies-preview';

const LINK_CLASS = 'text-link text-xs underline-offset-2 hover:underline';

function ExternalLink({ href, children }: { href: string | null; children: string }) {
  if (!href || !isWebUrl(href)) return null;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
      {children}
    </a>
  );
}

interface ReplyCardProps {
  ws: string;
  reply: Reply;
  marking: boolean;
  /** Which of this card's buttons started the running mark: it shows the spinner, the rest wait. */
  pressed: 'seen' | 'upTo' | null;
  onMarkSeen: () => void;
  /** Marks this reply and every older one seen; offered while an older one below is unseen too. */
  onMarkUpTo: (() => void) | null;
}

function ReplyCard({ ws, reply, marking, pressed, onMarkSeen, onMarkUpTo }: ReplyCardProps) {
  const t = useTranslations('replies');
  const format = useFormatter();
  const now = useNow();
  const seen = reply.seenAt !== null;
  return (
    <PanelSection role="listitem" data-testid="reply" data-seen={seen} aria-label={t('label', { author: reply.author })} className="gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={REPLY_TONE[seen ? 'seen' : 'new']}>{seen ? t('seen') : t('new')}</StatusBadge>
          {reply.authorUrl && isWebUrl(reply.authorUrl) ? (
            <a href={reply.authorUrl} target="_blank" rel="noopener noreferrer" className="font-semibold underline-offset-2 hover:underline">
              {reply.author}
            </a>
          ) : (
            <b className="font-semibold">{reply.author}</b>
          )}
          <ChannelChip channel={reply.platform} />
          <RelativeTime at={reply.publishedAt ?? reply.firstSeenAt} now={now} />
        </div>
        {seen ? (
          <span className="text-muted-foreground text-xs">
            {t('seenBy', { name: reply.seenByName ?? t('formerMember'), time: reply.seenAt ? formatDateTime(format, reply.seenAt) : '' })}
          </span>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {onMarkUpTo ? (
              <Button type="button" variant="ghost" disabled={marking} loading={pressed === 'upTo'} onClick={onMarkUpTo} aria-label={t('markUpToNamed', { author: reply.author })}>
                <CheckCheckIcon data-icon="inline-start" aria-hidden />
                {t('markUpTo')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" disabled={marking} loading={pressed === 'seen'} onClick={onMarkSeen} aria-label={t('markSeenNamed', { author: reply.author })}>
              <CheckIcon data-icon="inline-start" aria-hidden />
              {t('markSeen')}
            </Button>
          </div>
        )}
      </div>
      <p className="text-sm leading-relaxed whitespace-pre-line">{reply.text}</p>
      <blockquote className="bg-surface-raised text-muted-foreground rounded-lg border px-3 py-2 text-xs leading-relaxed whitespace-pre-line">
        <span className="font-semibold">{t('under', { time: formatDateTime(format, reply.comment.postedAt) })}</span> {reply.comment.text}
      </blockquote>
      <div className="flex flex-wrap gap-3">
        <ExternalLink href={reply.url}>{t('openReply')}</ExternalLink>
        <ExternalLink href={reply.comment.url}>{t('yourComment')}</ExternalLink>
        <ExternalLink href={reply.post.url}>{reply.post.author ? t('postBy', { author: reply.post.author }) : t('openPost')}</ExternalLink>
        <Link href={`/w/${ws}/leads?lead=${reply.leadId}`} className={LINK_CLASS}>
          {t('lead')}
        </Link>
      </div>
    </PanelSection>
  );
}

/**
 * Replies under the comments the workspace posted, newest first. Marking one seen, every one from a
 * reply down, or all of them up to the newest, clears them for the whole team; the unseen filter
 * lives in the URL.
 */
export function RepliesScreen({ ws }: { ws: string }) {
  const t = useTranslations('replies');
  const te = useTranslations('errors');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const [{ unseen }, setParams] = useQueryStates(repliesSearchParams);
  const query = useInfiniteQuery(repliesQuery(fetcher, ws, unseen));
  const replies = query.data?.pages.flatMap((page) => page.replies) ?? [];

  // One mutation serves every mark button; this names the one pressed so only it shows the spinner.
  const [pressed, setPressed] = useState<string | null>(null);
  const mark = useMutation({
    mutationFn: (input: MarkRepliesSeen) => markRepliesSeen(fetcher, ws, input),
    onSuccess: (result, input) => {
      if ('upTo' in input) toast(t('marked', { count: result.updated }));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: repliesKey(ws) }, { cancelRefetch: false }),
  });
  const pressedNow = mark.isPending ? pressed : null;
  const press = (key: string, input: MarkRepliesSeen) => {
    setPressed(key);
    mark.mutate(input);
  };
  // Up to the newest reply shown: one that arrives meanwhile stays unseen.
  const newest = replies[0];
  const anyUnseen = replies.some((reply) => reply.seenAt === null);

  let body;
  if (query.isError && !query.data) body = <ErrorState message={te('load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  else if (!query.data) body = <TableSkeleton rows={4} />;
  else if (!replies.length) {
    const copy = unseen ? 'emptyUnseen' : 'empty';
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageCircleReplyIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t(`${copy}.title`)}</EmptyTitle>
          <EmptyDescription>{t(`${copy}.description`)}</EmptyDescription>
        </EmptyHeader>
        {unseen ? null : <RepliesPreview />}
      </Empty>
    );
  } else {
    body = (
      <div role="list" aria-label={t('list')}>
        {replies.map((reply, index) => (
          <ReplyCard
            key={reply.id}
            ws={ws}
            reply={reply}
            marking={mark.isPending}
            pressed={pressedNow === `seen:${reply.id}` ? 'seen' : pressedNow === `upTo:${reply.id}` ? 'upTo' : null}
            onMarkSeen={() => press(`seen:${reply.id}`, { ids: [reply.id] })}
            onMarkUpTo={
              replies.slice(index + 1).some((older) => older.seenAt === null) ? () => press(`upTo:${reply.id}`, { upTo: reply.firstSeenAt }) : null
            }
          />
        ))}
      </div>
    );
  }

  return (
    <Panel>
      <PanelToolbar className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={unseen} onCheckedChange={(next) => void setParams({ unseen: next })} />
          {t('unseenOnly')}
        </label>
        <Button
          type="button"
          variant="outline"
          disabled={!newest || !anyUnseen || (mark.isPending && pressedNow !== 'all')}
          loading={pressedNow === 'all'}
          onClick={() => {
            if (newest) press('all', { upTo: newest.firstSeenAt });
          }}
        >
          <CheckCheckIcon data-icon="inline-start" aria-hidden />
          {t('markAll')}
        </Button>
      </PanelToolbar>
      {mark.error ? (
        <div className="px-4 pt-3">
          <FormAlert details={errorDetailsOf(mark.error)}>{t('seenFailed', { error: describe(mark.error) })}</FormAlert>
        </div>
      ) : null}
      {body}
      {query.isFetchNextPageError ? (
        <div className="px-4 pb-3">
          <ErrorAlert error={query.error} />
        </div>
      ) : null}
      {query.hasNextPage ? (
        <PanelFoot className="justify-center">
          <Button type="button" variant="outline" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {query.isFetchingNextPage ? t('loadingMore') : t('older')}
          </Button>
        </PanelFoot>
      ) : null}
    </Panel>
  );
}
