'use client';

import type { Channel, Source, SourceRun, SystemSourceSummary } from '@gomfeed/contracts';
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import { ChannelChip } from '@/components/app/channel-chip';
import { LinkButton } from '@/components/app/link-button';
import { QueryState } from '@/components/app/query-state';
import { Score } from '@/components/app/score';
import { StatusBadge } from '@/components/app/status-badge';
import { Card } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useHubFetcher } from '@/data/data-source-context';
import type { HubFetcher } from '@/data/hub/fetcher';
import { runSource } from '@/data/hub/sources';
import { itemsQuery, LEADS_PAGE_SIZE, leadPreviewQuery, sourcesKey, sourcesQuery, systemSummaryQuery } from '@/data/queries';
import { SourceChannel } from '@/features/sources/source-card';
import { useErrorText } from '@/lib/error-text';
import { cn } from '@/lib/utils';

import { OnboardingFrame } from './onboarding-frame';
import { type KindProgress, mainFailure, outcomeOf, phaseOf, progressByKind, type RunPhase, type SystemState } from './run-outcome';
import { type QueueEntry, runQueue, type RunQueueDeps } from './run-queue';
import { RECENT_ITEMS } from './setup-steps';
import { SetupActions } from './setup-shell';

/** How long one read may take before the screen stops waiting for it; also the wait for the system sources' first posts. */
export const RUN_TIMEOUT_MS = 5 * 60_000;
/** The longest wait for another read of the workspace to end before trying again. */
export const RUN_RETRY_MS = 20_000;
/** A read of the list while reads are open, in case an event was missed. */
const SAFETY_REFETCH_MS = 15_000;

class RunTimeoutError extends Error {}

const sourcesIn = (qc: QueryClient, ws: string) => qc.getQueryData<{ items: Source[] }>(sourcesKey(ws))?.items;

/** Settles with the first value `pick` finds in the cached source list, checked on each change of it. */
function whenSources<T>(qc: QueryClient, ws: string, pick: (sources: Source[]) => T | null, timeoutMs: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cache = qc.getQueryCache();
    const finish = (settle: () => void) => {
      stop();
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      settle();
    };
    const check = () => {
      const sources = sourcesIn(qc, ws);
      const found = sources ? pick(sources) : null;
      if (found !== null) finish(() => resolve(found));
    };
    const stop = cache.subscribe((event) => {
      if (event.type === 'updated' && event.query.queryHash === JSON.stringify(sourcesKey(ws))) check();
    });
    const timer = setTimeout(() => finish(() => reject(new RunTimeoutError('timeout'))), timeoutMs);
    const onAbort = () => finish(() => reject(new RunTimeoutError('aborted')));
    signal.addEventListener('abort', onAbort);
    check();
  });
}

/** The queue's links to the hub and to the source list `source.run` events keep fresh. */
export function queueDeps(qc: QueryClient, fetcher: HubFetcher, ws: string, signal: AbortSignal): Omit<RunQueueDeps, 'onChange'> {
  const refresh = () => qc.fetchQuery({ ...sourcesQuery(fetcher, ws), staleTime: 0 });
  const runOf = (sources: Source[], id: string) => sources.find((s) => s.id === id)?.lastRun ?? null;
  return {
    signal,
    start: async (id) => (await runSource(fetcher, ws, id)).runId,
    finished: async (id, runId) => {
      let wanted = runId;
      if (!wanted) {
        // BUSY: the read in progress is the source's last run.
        const current = runOf((await refresh()).items, id);
        if (!current) throw new RunTimeoutError('no run');
        if (current.finishedAt) return current;
        wanted = current.id;
      } else refresh().catch(() => undefined); // the wait below reads the list again
      return whenSources<SourceRun>(qc, ws, (sources) => {
        const run = runOf(sources, id);
        return run && run.id === wanted && run.finishedAt ? run : null;
      }, RUN_TIMEOUT_MS, signal);
    },
    nextRunEnd: async () => {
      const before = sourcesIn(qc, ws);
      await whenSources(qc, ws, (sources) => (sources !== before ? true : null), RUN_RETRY_MS, signal).catch(() => undefined);
    },
  };
}

/** Runs the queue once per list of ids while mounted; answers where each source is. */
function useRunQueue(ws: string, sourceIds: readonly string[]) {
  const qc = useQueryClient();
  const fetcher = useHubFetcher();
  const [entries, setEntries] = useState<Record<string, QueueEntry>>({});
  const [done, setDone] = useState(false);
  const key = sourceIds.join(',');
  useEffect(() => {
    const controller = new AbortController();
    const ids = key ? key.split(',') : [];
    setDone(false);
    void runQueue(ids, {
      ...queueDeps(qc, fetcher, ws, controller.signal),
      onChange: (id, entry) => {
        if (!controller.signal.aborted) setEntries((all) => ({ ...all, [id]: entry }));
      },
    }).then(() => {
      if (!controller.signal.aborted) setDone(true);
    });
    // Leaving stops the queue after the read in progress; a remount starts again (BUSY follows that read).
    return () => controller.abort();
  }, [qc, fetcher, ws, key]);
  return { entries, done };
}

/** Cards the run screen shows at most. */
const POSTS_SHOWN = 5;
/** Posts just read shown while classification catches up, or when it found no client. */
const RECENT_SHOWN = 3;
/**
 * How long the screen waits, once every source is read, for classification to find a client
 * before it says none was found. Classification and new leads arrive by the event stream; the
 * screen also reads the counts again on `SAFETY_REFETCH_MS` meanwhile.
 */
export const CLASSIFY_WAIT_MS = 90_000;

/** Where the system sources are: their summary read again until their first posts came, or the wait for them ended. */
function useSystemState(ws: string): { summary: SystemSourceSummary | undefined; state: SystemState } {
  const fetcher = useHubFetcher();
  const [late, setLate] = useState(false);
  const summary = useQuery({
    ...systemSummaryQuery(fetcher, ws),
    // `items.changed` reads it again as posts arrive; this covers a missed event.
    refetchInterval: (q) => (q.state.data && q.state.data.kinds.length > 0 && !q.state.data.lastDeliveredAt && !late ? SAFETY_REFETCH_MS : false),
  }).data;
  const served = (summary?.kinds.length ?? 0) > 0;
  const delivered = Boolean(summary?.lastDeliveredAt);
  useEffect(() => {
    if (!served || delivered) return;
    const timer = setTimeout(() => setLate(true), RUN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [served, delivered]);
  const state: SystemState = !served ? 'none' : delivered ? 'delivered' : late ? 'late' : 'waiting';
  return { summary, state };
}

/**
 * The wizard's last step: what the first read found, how far the reading of each kind of source
 * the save added went, and whether the system sources of the industry delivered their first posts.
 */
export function RunScreen({ ws, sourceIds }: { ws: string; sourceIds: readonly string[] }) {
  const t = useTranslations('onboarding.run');
  const errorText = useErrorText();
  const fetcher = useHubFetcher();
  const { entries, done: queueDone } = useRunQueue(ws, sourceIds);
  const system = useSystemState(ws);
  const systemKinds = system.summary?.kinds ?? [];
  const done = queueDone && system.state !== 'waiting';
  const [waitOver, setWaitOver] = useState(false);
  const queued = sourceIds.map((id) => entries[id]);
  const ownRead = queued.reduce((sum, entry) => sum + (entry?.state === 'done' ? entry.run.new : 0), 0);
  // Posts the system delivered are in the workspace already: the newest page counts them.
  const recentQuery = useQuery({ ...itemsQuery(fetcher, ws, RECENT_ITEMS), enabled: system.state === 'delivered' || (queueDone && ownRead > 0) });
  const delivered = system.state === 'delivered' ? (recentQuery.data?.total ?? 0) : 0;
  const read = Math.max(ownRead, delivered);
  /** Once the reads brought posts, and until the wait ends, the counts are read again in case an event was missed. */
  const waiting = done && read > 0 && !waitOver;
  const sources = useQuery({ ...sourcesQuery(fetcher, ws), refetchInterval: queueDone ? false : SAFETY_REFETCH_MS });
  const leads =
    useQuery({
      ...leadPreviewQuery(fetcher, ws, { limit: LEADS_PAGE_SIZE }),
      refetchInterval: (q) => (waiting && !q.state.data?.items.length ? SAFETY_REFETCH_MS : false),
    }).data?.items ?? [];
  const found = leads.length;
  const firstLead = leads[0]?.id ?? null;

  const finished = queued.filter((entry) => entry?.state === 'done' || entry?.state === 'failed').length;
  const total = sourceIds.length;
  // The system sources count as one step: their first delivery, or the end of the wait for it.
  const steps = total + (system.state === 'none' ? 0 : 1);
  const stepsDone = finished + (system.state === 'delivered' || system.state === 'late' ? 1 : 0);
  const percent = steps ? Math.round((stepsDone / steps) * 100) : 100;
  const outcome = outcomeOf(queued, found, delivered > 0);

  // The wait starts once every source is read and none of what came is a client yet; a client ends it.
  const waitFor = done && read > 0 && (outcome === 'empty' || outcome === 'partial');
  useEffect(() => {
    if (!waitFor) return;
    const timer = setTimeout(() => setWaitOver(true), CLASSIFY_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waitFor]);
  const phase = phaseOf({ done: queueDone, outcome, read, waitOver, system: system.state });
  const recent = read > 0 && (phase === 'filtering' || phase === 'empty' || phase === 'partial') ? (recentQuery.data?.items ?? []) : [];

  const headings: Record<RunPhase, string> = {
    reading: t('title'),
    found: t('doneLead'),
    filtering: t('filtering', { count: read }),
    pending: t('pendingTitle'),
    empty: t('nothingTitle'),
    partial: t('nothingTitle'),
    allFailed: t('allFailed'),
  };
  const leadOf: Record<RunPhase, string> = {
    reading: t('lead'),
    found: t('doneLeadLead'),
    filtering: t('filteringLead'),
    pending: t('pendingLead'),
    empty: t('doneLeadAfter'),
    partial: t('partialLead'),
    allFailed: t('allFailedLead', { reason: errorText(mainFailure(queued)).text }),
  };

  const posts: PostCardProps[] = leads
    .slice(0, POSTS_SHOWN)
    .map((lead) => ({ ...lead.item, id: lead.id, score: lead.score, href: `/w/${ws}/leads?lead=${encodeURIComponent(lead.id)}` }));

  return (
    <OnboardingFrame view="run" heading={headings[phase]} lead={leadOf[phase]}>
      <p className="sr-only" role="status">
        {headings[phase]}
      </p>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="flex flex-col gap-3" aria-labelledby="onboarding-posts-title">
          <div className="flex items-baseline justify-between gap-3">
            <h2 id="onboarding-posts-title" className="text-h2 font-semibold">
              {t('posts')}
            </h2>
            {found > 0 ? <span className="text-muted-foreground text-sm tabular-nums">{t('postsCount', { count: found })}</span> : null}
          </div>
          {posts.length > 0 ? (
            <PostList posts={posts} />
          ) : phase === 'allFailed' ? (
            <FailedRead ws={ws} />
          ) : phase === 'filtering' ? (
            <Card className="flex-row items-center gap-3 p-5 text-sm">
              <Spinner aria-hidden className="text-primary" />
              <span className="text-muted-foreground">{t('filteringCard')}</span>
            </Card>
          ) : phase === 'empty' || phase === 'partial' ? (
            <NothingFound ws={ws} read={read} />
          ) : phase === 'pending' ? (
            <Card className="text-muted-foreground border-border border border-dashed bg-transparent p-5 text-sm shadow-none">{t('pendingCard')}</Card>
          ) : (
            <Card className="text-muted-foreground border-border border border-dashed bg-transparent p-5 text-sm shadow-none">{t('postsWaiting')}</Card>
          )}
          {posts.length === 0 && recent.length > 0 ? (
            <div className="mt-3 flex flex-col gap-3">
              <h3 className="text-body font-semibold">{t('recent')}</h3>
              <PostList posts={recent.slice(0, RECENT_SHOWN)} />
            </div>
          ) : null}
        </section>
        <Card className="gap-4 p-5" role="region" aria-labelledby="onboarding-progress-title">
          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-3">
              <h2 id="onboarding-progress-title" className="text-body font-semibold">
                {t('progressTitle')}
              </h2>
              <span className="text-muted-foreground text-sm tabular-nums" role="status">
                {done ? t('progressDone') : total > 0 ? t('counter', { done: finished, total }) : t('reading')}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label={t('progress')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="bg-muted h-1.5 overflow-hidden rounded-full"
            >
              <div
                className="bg-primary h-full rounded-full transition-[width] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
                style={{ width: `${percent}%` }}
              />
            </div>
            <p className="flex items-baseline gap-2">
              <strong className="text-h2 tabular-nums">{read}</strong>
              <span className="text-muted-foreground text-sm">{t('newPosts', { count: read })}</span>
            </p>
          </div>
          <QueryState query={sources} errorTitle={t('loadFailed')}>
            {(list) => {
              const rows = sourceIds.map((id) => list.items.find((s) => s.id === id)).filter((s): s is Source => Boolean(s));
              if (rows.length === 0 && systemKinds.length === 0) return <p className="text-muted-foreground text-sm">{t('noSources')}</p>;
              return (
                <>
                  {rows.length > 0 ? (
                    <ul aria-label={t('sources')} className="border-subtle flex flex-col border-t">
                      {progressByKind(rows, entries).map((kind) => (
                        <KindRow key={kind.key} kind={kind} current={found > 0} blocked={phase === 'allFailed'} />
                      ))}
                    </ul>
                  ) : null}
                  {systemKinds.length > 0 ? (
                    <ul aria-label={t('systemSources')} className="border-subtle flex flex-col border-t">
                      {systemKinds.map((kind) => (
                        <SystemKindRow key={`${kind.channel}|${kind.action}`} kind={kind} state={system.state} />
                      ))}
                    </ul>
                  ) : null}
                </>
              );
            }}
          </QueryState>
        </Card>
      </div>
      <SetupActions hint={done ? undefined : t('leave')}>
        <div className="flex flex-wrap items-center gap-2">
          <LinkButton href={`/w/${ws}`} variant={firstLead || phase === 'allFailed' ? 'outline' : 'default'}>
            {t('dashboard')}
          </LinkButton>
          {firstLead ? (
            <LinkButton href={`/w/${ws}/leads?lead=${encodeURIComponent(firstLead)}`}>
              {t('openLead')}
              <ArrowRightIcon data-icon="inline-end" aria-hidden />
            </LinkButton>
          ) : null}
        </div>
      </SetupActions>
    </OnboardingFrame>
  );
}

/** One kind of the system sources: how many the system reads, and whether their first posts came. */
function SystemKindRow({ kind, state }: { kind: SystemSourceSummary['kinds'][number]; state: SystemState }) {
  const t = useTranslations('onboarding.run');
  return (
    <li className="border-subtle flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b py-3 text-sm last:border-b-0 last:pb-0" data-state={state}>
      <span className="flex min-w-0 items-center gap-2">
        <SourceChannel source={kind} />
        <span className="text-muted-foreground tabular-nums">{t('systemKindCount', { count: kind.count })}</span>
      </span>
      <span className="text-muted-foreground flex items-center gap-1.5">
        {state === 'waiting' ? <Spinner aria-hidden className="text-primary" /> : null}
        {state === 'delivered' ? t('systemDelivered') : state === 'late' ? t('systemLate') : t('systemWaiting')}
      </span>
    </li>
  );
}

/**
 * One kind of source: its channel and how, how many sources, and one status for them all. A read
 * that failed for a passing reason says the system reads it again; one the person can fix says
 * what to do. Red only when no source at all could be read (`blocked`): the heading then says why.
 */
function KindRow({ kind, current, blocked }: { kind: KindProgress<Source>; current: boolean; blocked: boolean }) {
  const t = useTranslations('onboarding.run');
  const errorText = useErrorText();
  const fix = kind.action ? errorText(kind.action) : null;
  let status: string;
  if (kind.state === 'waiting') status = t('waiting');
  else if (kind.state === 'reading') status = t('reading');
  else if (blocked || (kind.ok === 0 && kind.retrying === 0)) status = t('notRead');
  else if (kind.ok === 0) status = t('retry');
  else {
    const posts = kind.read === 0 && current ? t('doneCurrent') : t('done', { count: kind.read });
    status = kind.retrying > 0 ? `${posts} · ${t('someRetry', { count: kind.retrying })}` : posts;
  }
  return (
    <li className="border-subtle flex flex-col gap-1 border-b py-3 last:border-b-0 last:pb-0" data-state={kind.state}>
      <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <span className="flex min-w-0 items-center gap-2">
          <SourceChannel source={kind.first} />
          <span className="text-muted-foreground tabular-nums">{t('kindCount', { count: kind.count })}</span>
        </span>
        <span className={cn('flex items-center gap-1.5', blocked ? 'text-destructive' : 'text-muted-foreground')}>
          {kind.state === 'reading' ? <Spinner aria-hidden className="text-primary" /> : null}
          {status}
        </span>
      </span>
      {fix ? (
        <span className="flex flex-col items-start gap-1 text-sm">
          <StatusBadge tone="warn">{fix.short}</StatusBadge>
          <span className="text-muted-foreground">{fix.text}</span>
        </span>
      ) : null}
    </li>
  );
}

interface PostCardProps {
  id: string;
  channel: Channel;
  author: string | null;
  text: string;
  /** A lead: its score and a link to its draft. */
  score?: number | null;
  href?: string;
}

function PostList({ posts }: { posts: readonly PostCardProps[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {posts.map((post) => (
        <li key={post.id}>
          <PostCard {...post} />
        </li>
      ))}
    </ul>
  );
}

function PostCard({ channel, author, text, score, href }: PostCardProps) {
  const t = useTranslations('onboarding.run');
  return (
    <Card className="gap-2.5 p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <ChannelChip channel={channel} />
          <span className="text-body truncate font-medium">{author ?? t('unknownAuthor')}</span>
        </span>
        {score !== undefined ? <Score score={score} /> : null}
      </div>
      <p className="text-body text-muted-foreground line-clamp-3 break-words">{text}</p>
      {href ? (
        <div>
          <LinkButton href={href} variant="ghost" className="text-link -ml-2">
            {t('openDraft')}
            <ArrowRightIcon data-icon="inline-end" aria-hidden />
          </LinkButton>
        </div>
      ) : null}
    </Card>
  );
}

/** No source could be read: the way to the sources, where each failure says what to fix. */
function FailedRead({ ws }: { ws: string }) {
  const t = useTranslations('onboarding.run.failedCard');
  return (
    <Card className="gap-3 p-5">
      <h3 className="text-body font-semibold">{t('title')}</h3>
      <p className="text-muted-foreground text-sm">{t('description')}</p>
      <div>
        <LinkButton href={`/w/${ws}/sources`}>{t('sources')}</LinkButton>
      </div>
    </Card>
  );
}

/** The first run found no post that may be a client: what widens the search. */
function NothingFound({ ws, read }: { ws: string; read: number }) {
  const t = useTranslations('onboarding.run.nothing');
  return (
    <Card className="gap-3 p-5">
      <h3 className="text-body font-semibold">{t('title')}</h3>
      <p className="text-muted-foreground text-sm">{t('description', { read })}</p>
      <div className="flex flex-wrap gap-2">
        <LinkButton href={`/w/${ws}/settings/topics`} variant="outline">
          {t('keywords')}
        </LinkButton>
        <LinkButton href={`/w/${ws}/sources`} variant="outline">
          {t('sources')}
        </LinkButton>
      </div>
      <p className="text-muted-foreground flex flex-wrap items-center gap-x-2 text-sm">
        <span>{t('agent')}</span>
        <Link href={`/w/${ws}/agents/enroll`} className="text-link font-medium underline-offset-4 hover:underline">
          {t('install')}
        </Link>
      </p>
    </Card>
  );
}
