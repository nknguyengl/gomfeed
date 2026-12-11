'use client';

import type { LeadDetail as LeadDetailData } from '@gomfeed/contracts';
import { useQuery } from '@tanstack/react-query';
import { ExternalLinkIcon, HandIcon, MousePointerClickIcon, SearchXIcon, TriangleAlertIcon, XIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { ChannelChip } from '@/components/app/channel-chip';
import { DetailAside, DetailPlaceholder } from '@/components/app/detail-split';
import { ErrorState } from '@/components/app/error-state';
import { Panel, PanelHead, PanelSection, PanelTitle } from '@/components/app/panel';
import { StatusBadge } from '@/components/app/status-badge';
import { Badge } from '@/components/reui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorCodeOf } from '@/data/hub/errors';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { leadDetailQuery } from '@/data/queries';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useChannelName } from '@/lib/source-display';
import { LEAD_STATUS_TONE } from '@/lib/status-tone';
import { isWebUrl } from '@/lib/web-url';
import { errorDetailsOf } from '@/lib/describe-error';

import { PostStatus } from '../outreach/post-status';

import { LeadClaim } from './lead-claim';
import { LeadContact } from './lead-contact';
import { LeadDecision } from './lead-decision';
import { LeadHistory } from './lead-history';
import { useWorkspaceMembers } from './lead-members';
import { LeadScore } from './lead-score';

function DetailSkeleton() {
  const t = useTranslations('dataGrid');
  return (
    <PanelSection aria-busy="true" className="gap-3">
      <span role="status" className="sr-only">
        {t('loading')}
      </span>
      <Skeleton className="h-6 w-1/2" />
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-32 w-full" />
    </PanelSection>
  );
}

interface LeadBodyProps {
  ws: string;
  detail: LeadDetailData;
  me: string | null;
}

/** A loaded lead: holder, post, contact, score, draft, posting and history. */
export function LeadBody({ ws, detail: { lead, events }, me }: LeadBodyProps) {
  const t = useTranslations();
  const channelName = useChannelName();
  const format = useFormatter();
  const now = useNow();
  const author = lead.item.author ?? t('common.anonymous');
  const members = useWorkspaceMembers(ws);

  return (
    <>
      <PanelSection className="gap-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h3 className="text-h2 truncate font-semibold tracking-tight">{author}</h3>
            <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
              <ChannelChip channel={lead.item.channel} />
              {lead.item.postedAt ? (
                <time dateTime={lead.item.postedAt} title={formatDateTime(format, lead.item.postedAt)} className="tabular-nums">
                  {'· '}
                  {t('leads.detail.posted', { time: formatRelative(format, lead.item.postedAt, now) })}
                </time>
              ) : null}
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
            <StatusBadge tone={LEAD_STATUS_TONE[lead.status]}>{t(`states.leadStatus.${lead.status}`)}</StatusBadge>
            {lead.status === 'skipped' && lead.skipKind === 'not_a_lead' ? (
              <Badge variant="outline" radius="full">
                {t('leads.detail.notALead')}
              </Badge>
            ) : null}
          </div>
        </div>
        {lead.authorRecentlyContacted ? (
          <p className="text-warning-foreground flex items-center gap-1.5 text-xs">
            <TriangleAlertIcon aria-hidden className="size-3.5" />
            {t('leads.detail.recentlyContacted')}
          </p>
        ) : null}
        <LeadClaim key={lead.id} ws={ws} lead={lead} me={me} members={members} />
      </PanelSection>
      <PanelSection className="gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('leads.detail.post')}</h3>
          {isWebUrl(lead.item.url) ? (
            <a
              href={lead.item.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('leads.detail.openPost', { author, channel: channelName(lead.item.channel) })}
              className={buttonVariants({ variant: 'ghost', size: 'sm' })}
            >
              <ExternalLinkIcon data-icon="inline-start" aria-hidden />
              {t('leads.detail.open')}
            </a>
          ) : null}
        </div>
        <blockquote className="bg-surface-raised rounded-lg border px-3 py-2.5 text-sm leading-relaxed whitespace-pre-line">{lead.item.text}</blockquote>
      </PanelSection>
      <PanelSection>
        <LeadContact text={lead.item.text} />
      </PanelSection>
      <PanelSection>
        <LeadScore lead={lead} />
      </PanelSection>
      <PanelSection className="gap-2">
        <h3 className="text-sm font-semibold">{t('leads.detail.draft')}</h3>
        <LeadDecision key={lead.id} ws={ws} lead={lead} me={me} members={members} />
      </PanelSection>
      {lead.manualPost ? (
        <PanelSection className="gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            <HandIcon aria-hidden className="text-muted-foreground size-4" />
            {t('leads.detail.manualPost.title')}
          </h3>
          <p className="text-muted-foreground text-xs">
            {t('leads.detail.manualPost.by', {
              name:
                lead.manualPost.by === me
                  ? t('leads.detail.manualPost.me')
                  : (members.nameOf(lead.manualPost.by) ?? t('leads.detail.manualPost.formerMember')),
              time: formatRelative(format, lead.manualPost.at, now),
            })}
          </p>
        </PanelSection>
      ) : null}
      {lead.post ? (
        <PanelSection className="gap-2">
          <h3 className="text-sm font-semibold">{t('outreach.post.title')}</h3>
          <PostStatus ws={ws} post={lead.post} />
        </PanelSection>
      ) : null}
      <PanelSection>
        <LeadHistory events={events} me={me} now={now} />
      </PanelSection>
    </>
  );
}

export interface LeadDetailProps {
  ws: string;
  /** The id in `?lead=`, null when no lead is picked. */
  selectedId: string | null;
  me: string | null;
  onClose: () => void;
}

/**
 * The picked lead read from the hub with its history, or what stands in for it: nothing picked,
 * an unknown id, a failed read or the loading skeleton.
 */
export function LeadDetailContent({ ws, selectedId, me }: Pick<LeadDetailProps, 'ws' | 'selectedId' | 'me'>) {
  const t = useTranslations();
  const query = useQuery({ ...leadDetailQuery(useHubFetcher(), ws, selectedId ?? ''), enabled: selectedId !== null });

  if (!selectedId) {
    return (
      <PanelSection>
        <DetailPlaceholder icon={<MousePointerClickIcon aria-hidden />} title={t('leads.detail.none')} description={t('leads.detail.noneDescription')} />
      </PanelSection>
    );
  }
  if (query.isError && errorCodeOf(query.error) === 'NOT_FOUND') {
    return (
      <PanelSection>
        <DetailPlaceholder icon={<SearchXIcon aria-hidden />} title={t('leads.detail.missing')} description={t('leads.detail.missingDescription')} />
      </PanelSection>
    );
  }
  if (query.isError) {
    return (
      <PanelSection>
        <ErrorState message={t('errors.load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />
      </PanelSection>
    );
  }
  if (!query.data) return <DetailSkeleton />;
  return <LeadBody ws={ws} detail={query.data} me={me} />;
}

/** The picked lead beside the list, read from the hub with its history: an unknown id says so. */
export function LeadDetail({ ws, selectedId, me, onClose }: LeadDetailProps) {
  const t = useTranslations();
  return (
    <DetailAside label={t('leads.detail.label')} selectedId={selectedId} onClose={onClose}>
      <Panel>
        <PanelHead>
          <PanelTitle>{t('leads.detail.label')}</PanelTitle>
          {selectedId ? (
            <Button variant="ghost" size="icon" onClick={onClose} aria-label={t('common.close')}>
              <XIcon aria-hidden />
            </Button>
          ) : null}
        </PanelHead>
        <LeadDetailContent ws={ws} selectedId={selectedId} me={me} />
      </Panel>
    </DetailAside>
  );
}
