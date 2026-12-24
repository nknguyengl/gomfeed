'use client';

import { ResolveUnknownInput, type UnknownPost, type VerifyResult } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleHelpIcon, ExternalLinkIcon, RotateCwIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';

import { ChannelChip } from '@/components/app/channel-chip';
import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { ErrorState } from '@/components/app/error-state';
import { FormField } from '@/components/app/form-field';
import { Panel, PanelSection } from '@/components/app/panel';
import { RelativeTime } from '@/components/app/relative-time';
import { StatusBadge } from '@/components/app/status-badge';
import { TableSkeleton } from '@/components/app/table-skeleton';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Input } from '@/components/ui/input';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { artifactUrl, resolveUnknownPost, verifyUnknownPost } from '@/data/hub/outreach';
import { leadCountsQuery, outreachKey, unknownPostsQuery, wsKey } from '@/data/queries';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useErrorToast } from '@/lib/use-error-toast';
import { formatDateTime } from '@/lib/format';
import { useCan } from '@/lib/permissions';
import { isWebUrl } from '@/lib/web-url';
import { useWorkspace } from '@/providers/workspace-provider';
import { platformName } from '@/lib/source-display';

import { useWorkspaceMembers } from '../leads/lead-members';
import { useApproverName } from './outreach-labels';
import { UnknownPostsPreview } from './unknown-posts-preview';

const LINK_CLASS = 'text-link inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline';
const CHECK_RUNNING: readonly VerifyResult['state'][] = ['queued', 'leased', 'started'];

function VerifyView({ verify, waitsUntil }: { verify: VerifyResult | null; waitsUntil: string | null }) {
  const t = useTranslations('outreach.unknown.verify');
  const tj = useTranslations('agents.jobState');
  const format = useFormatter();
  if (!verify) return <p className="text-muted-foreground text-xs">{t('none')}</p>;
  let outcome;
  if (verify.state === 'succeeded') outcome = verify.found ? t('found') : t('notFound');
  else outcome = t('state', { state: tj(verify.state) });
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span>
        {t('last')} <b className="font-semibold">{outcome}</b>
      </span>
      {verify.finishedAt ? (
        <time dateTime={verify.finishedAt} className="tabular-nums text-muted-foreground">
          {formatDateTime(format, verify.finishedAt)}
        </time>
      ) : null}
      {verify.commentUrl && isWebUrl(verify.commentUrl) ? (
        <a href={verify.commentUrl} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          {t('comment')}
        </a>
      ) : null}
      {waitsUntil ? <span className="text-muted-foreground">{t('resting', { until: formatDateTime(format, waitsUntil) })}</span> : null}
    </p>
  );
}

type Decision = { outcome: 'posted' | 'not_posted'; item: UnknownPost } | null;

interface UnknownCardProps {
  ws: string;
  item: UnknownPost;
  approver: (approvedBy: string | null) => string;
  canDecide: boolean;
  onDecide: (decision: NonNullable<Decision>) => void;
}

function UnknownCard({ ws, item, approver, canDecide, onDecide }: UnknownCardProps) {
  const t = useTranslations('outreach.unknown');
  const now = useNow();
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const errorToast = useErrorToast();
  const { post } = item;
  const verify = useMutation({
    mutationFn: () => verifyUnknownPost(fetcher, ws, post.jobId),
    onSuccess: () => toast(t('checkQueued')),
    onError: (error) => errorToast(error),
    onSettled: () => void qc.invalidateQueries({ queryKey: outreachKey(ws) }, { cancelRefetch: false }),
  });
  const checking = verify.isPending || (item.latestVerify !== null && CHECK_RUNNING.includes(item.latestVerify.state));
  const account = post.accountHandle ?? t('removedAccount');

  return (
    <PanelSection data-testid="unknown-post" aria-label={t('label', { account })} className="gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge tone="warn">{t('title')}</StatusBadge>
        <ChannelChip channel={post.platform} />
        <b className="font-semibold">{account}</b>
        <span className="text-muted-foreground text-xs">{t('meta', { platform: platformName(post.platform), attempt: post.attempt, approver: approver(post.approvedBy) })}</span>
      </div>
      <dl className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span className="flex items-center gap-1">
          <dt>{t('started')}</dt>
          <dd>
            <RelativeTime at={post.startedAt} now={now} />
          </dd>
        </span>
        <span className="flex items-center gap-1">
          <dt>{t('heartbeat')}</dt>
          <dd>
            <RelativeTime at={item.lastHeartbeatAt} now={now} />
          </dd>
        </span>
      </dl>
      <blockquote className="bg-surface-raised rounded-lg border px-3 py-2.5 text-sm leading-relaxed whitespace-pre-line">{post.text}</blockquote>
      <div className="flex flex-wrap gap-3">
        <Link href={`/w/${ws}/leads?lead=${post.leadId}`} className={LINK_CLASS}>
          {t('lead')}
        </Link>
        {isWebUrl(post.postUrl) ? (
          <a href={post.postUrl} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
            <ExternalLinkIcon aria-hidden className="size-3" />
            {t('openPost')}
          </a>
        ) : null}
      </div>
      <VerifyView verify={item.latestVerify} waitsUntil={item.checkWaitsUntil} />
      {item.artifacts.length ? (
        <div className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold">{t('screenshots')}</h3>
          <div className="flex flex-wrap gap-2">
            {item.artifacts.map((artifact, index) => {
              const name = t('screenshot', { n: index + 1 });
              const href = artifactUrl(ws, artifact.id);
              return artifact.contentType.startsWith('image/') ? (
                <a key={artifact.id} href={href} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-lg border">
                  {/* An uploaded screenshot of unknown size, served by the hub: next/image would need its dimensions. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={href} alt={name} className="h-32 w-auto object-cover" />
                </a>
              ) : (
                <a key={artifact.id} href={href} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
                  {name}
                </a>
              );
            })}
          </div>
        </div>
      ) : null}
      {canDecide ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => onDecide({ outcome: 'posted', item })}>
              {t('markPosted')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!item.canMarkNotPosted}
              title={item.canMarkNotPosted ? undefined : t('notPostedHint')}
              aria-describedby={item.canMarkNotPosted ? undefined : `not-posted-hint-${post.jobId}`}
              onClick={() => onDecide({ outcome: 'not_posted', item })}
            >
              {t('markNotPosted')}
            </Button>
            <Button type="button" variant="ghost" loading={checking} onClick={() => verify.mutate()}>
              <RotateCwIcon data-icon="inline-start" aria-hidden />
              {checking ? t('checking') : t('checkAgain')}
            </Button>
          </div>
          {item.canMarkNotPosted ? null : (
            <p id={`not-posted-hint-${post.jobId}`} className="text-muted-foreground text-xs">
              {t('notPostedHint')}
            </p>
          )}
        </div>
      ) : null}
    </PanelSection>
  );
}

/**
 * Writes the agent may or may not have posted. A member who may publish checks the page, then marks
 * each posted or not posted, or queues another check; the agent's own late result still wins.
 */
export function UnknownPosts({ ws }: { ws: string }) {
  const me = useWorkspace().memberId;
  const t = useTranslations('outreach.unknown');
  const te = useTranslations('errors');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const canDecide = useCan('draft:publish');
  const query = useQuery(unknownPostsQuery(fetcher, ws));
  // Samples show only before the first reply is posted: later, none to check is the healthy state.
  const counts = useQuery(leadCountsQuery(fetcher, ws));
  const firstUse = counts.data?.posted === 0;
  const members = useWorkspaceMembers(ws);
  const approver = useApproverName(members.nameOf, me);
  const [decision, setDecision] = useState<Decision>(null);
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string | undefined>();

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: outreachKey(ws) }, { cancelRefetch: false });
    void qc.invalidateQueries({ queryKey: wsKey(ws, 'leads') }, { cancelRefetch: false });
  };
  const resolve = useMutation({
    mutationFn: ({ jobId, input }: { jobId: string; input: ResolveUnknownInput }) => resolveUnknownPost(fetcher, ws, jobId, input),
    onSuccess: (_data, { input }) => {
      toast(input.outcome === 'posted' ? t('posted.done') : t('notPosted.done'));
      close();
    },
    // A conflict means another member settled it first: the refresh shows their decision.
    onSettled: refresh,
  });
  function close() {
    setDecision(null);
    setLink('');
    setLinkError(undefined);
    resolve.reset();
  }
  const confirm = () => {
    if (!decision) return;
    const jobId = decision.item.post.jobId;
    if (decision.outcome === 'not_posted') {
      resolve.mutate({ jobId, input: { outcome: 'not_posted' } });
      return;
    }
    const commentUrl = link.trim();
    const input = ResolveUnknownInput.safeParse(commentUrl ? { outcome: 'posted', commentUrl } : { outcome: 'posted' });
    if (!input.success) {
      setLinkError(t('posted.linkError'));
      return;
    }
    setLinkError(undefined);
    resolve.mutate({ jobId, input: input.data });
  };

  let body;
  if (query.isError) body = <ErrorState message={te('load')} details={errorDetailsOf(query.error)} onRetry={() => void query.refetch()} />;
  else if (!query.data) body = <TableSkeleton rows={3} />;
  else if (!query.data.items.length) {
    body = (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CircleHelpIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('empty.title')}</EmptyTitle>
          <EmptyDescription>{t('empty.description')}</EmptyDescription>
        </EmptyHeader>
        {firstUse ? <UnknownPostsPreview /> : null}
      </Empty>
    );
  } else {
    body = (
      <div role="list" aria-label={t('list')}>
        {query.data.items.map((item) => (
          <div role="listitem" key={item.post.jobId} className="border-subtle border-b last:border-b-0 [&>section]:border-b-0">
            <UnknownCard ws={ws} item={item} approver={approver} canDecide={canDecide} onDecide={setDecision} />
          </div>
        ))}
      </div>
    );
  }

  const error = resolve.error ? (isHubError(resolve.error, 'CONFLICT') ? t('conflict') : describe(resolve.error)) : null;
  const copy = decision?.outcome === 'not_posted' ? 'notPosted' : 'posted';
  return (
    <>
      <Panel>{body}</Panel>
      <ConfirmDialog
        open={decision !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={t(`${copy}.title`)}
        description={t(`${copy}.description`)}
        confirmLabel={t(`${copy}.confirm`)}
        pending={resolve.isPending}
        error={error}
        errorDetails={errorDetailsOf(resolve.error)}
        onConfirm={confirm}
      >
        {decision?.outcome === 'posted' ? (
          <FormField label={t('posted.link')} error={linkError}>
            {(control) => (
              <Input {...control} type="url" inputMode="url" placeholder="https://" value={link} disabled={resolve.isPending} onChange={(event) => setLink(event.target.value)} />
            )}
          </FormField>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
