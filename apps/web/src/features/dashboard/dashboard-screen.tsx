'use client';

import { useQuery } from '@tanstack/react-query';
import { RssIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useQueryState } from 'nuqs';
import { useMemo, useRef, useState } from 'react';

import { ErrorState } from '@/components/app/error-state';
import { LinkButton } from '@/components/app/link-button';
import { Card } from '@/components/ui/card';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import { useHubFetcher, useNow } from '@/data/data-source-context';
import { pendingLeads, sourceTotals } from '@/data/dashboard-view';
import {
  accountsQuery,
  agentsQuery,
  itemActivityQuery,
  itemMatchCountQuery,
  latestLeadsQuery,
  leadCountsQuery,
  leadSettingsQuery,
  pendingLeadsQuery,
  radarLeadsQuery,
  sourcesQuery,
  systemSummaryQuery,
} from '@/data/queries';
import {
  dayLeadsHref,
  activityHours,
  activityTotals,
  DOCK_SIZE,
  dockLeads,
  dustSpecks,
  feedEvents,
  latestLeads,
  NO_FILTER,
  OLDER_DOCK_SIZE,
  type RadarFilter,
  radarLeads,
  radarSectors,
  radarSummary,
  radarTag,
} from '@/data/radar-view';
import { selectedParser } from '@/lib/search-params';
import { useCan } from '@/lib/permissions';
import { useWorkspace } from '@/providers/workspace-provider';
import { SourcesPreview } from '@/features/sources/sources-preview';
import { SystemSummaryCard } from '@/features/sources/system-summary-card';
import { errorDetailsOf } from '@/lib/describe-error';

import { AttentionCard } from './attention-card';
import { ChannelCard } from './channel-card';
import { GettingStartedCard } from './getting-started-card';
import { RecentRunsCard } from './recent-runs-card';
import { useListening } from './radar/listening-chip';
import type { OpenAt } from './radar/radar-card';
import { RadarActivity } from './radar/radar-activity';
import { RadarDock } from './radar/radar-dock';
import { RadarEmptyHelp } from './radar/radar-empty-help';
import { RadarFeed } from './radar/radar-feed';
import { RadarFilters } from './radar/radar-filters';
import { RadarHero } from './radar/radar-hero';
import { RadarLeadSheet } from './radar/radar-lead-sheet';
import { RadarLegend } from './radar/radar-legend';
import { RadarSources } from './radar/radar-sources';
import { RadarStage } from './radar/radar-stage';
import { useArrivalChoreography } from './radar/use-arrival-choreography';
import { SourceHealthBanner } from './source-health-banner';


function DashboardSkeleton() {
  const t = useTranslations('dataGrid');
  return (
    <div aria-busy="true" className="flex flex-col gap-5">
      <span role="status" className="sr-only">
        {t('loading')}
      </span>
      <div className="flex flex-wrap items-center gap-6">
        <Skeleton className="h-15 w-20" />
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="h-3 w-64 max-w-full" />
        </div>
        <div className="flex gap-2 md:ms-auto">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-14 w-24 rounded-xl" />
          ))}
        </div>
      </div>
      <Skeleton className="h-8 w-80 max-w-full rounded-full" />
      <div className="grid items-start gap-6 xl:grid-cols-[18rem_minmax(0,1fr)_21rem]">
        <Skeleton className="h-64 rounded-xl max-xl:hidden" />
        <Skeleton className="mx-auto aspect-square w-full max-w-md rounded-full" />
        <Skeleton className="h-64 rounded-xl max-xl:hidden" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <Card key={i} className="gap-3 px-4">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-48" />
            <Skeleton className="h-24 w-full" />
          </Card>
        ))}
      </div>
    </div>
  );
}

/**
 * The dashboard's blocks, read from the same lists the other screens read. One failed read shows
 * one error for the screen; a workspace without sources, its own or the system's, shows the way to add the first.
 */
export function DashboardScreen({ ws }: { ws: string }) {
  const t = useTranslations();
  const fetcher = useHubFetcher();
  const now = useNow();
  const canAddSource = useCan('source:manage');
  const canReadLeads = useCan('lead:read');
  const canConfigure = useCan('lead:configure');
  const me = useWorkspace().memberId;
  const leadsHref = dayLeadsHref(ws);
  const [filter, setFilter] = useState<RadarFilter>(NO_FILTER);
  const [litId, setLitId] = useState<string | null>(null);
  // The lead opened from the radar, in the URL so a reload or a shared link opens it again.
  const [openLead, setOpenLead] = useQueryState('lead', selectedParser);
  const [openAt, setOpenAt] = useState<OpenAt>('top');
  const open = (id: string, at: OpenAt = 'top') => {
    setOpenAt(at);
    void setOpenLead(id);
  };
  const sources = useQuery(sourcesQuery(fetcher, ws));
  const agents = useQuery(agentsQuery(fetcher, ws));
  const accounts = useQuery(accountsQuery(fetcher, ws));
  const counts = useQuery(leadCountsQuery(fetcher, ws));
  const waiting = useQuery(pendingLeadsQuery(fetcher, ws));
  const settings = useQuery(leadSettingsQuery(fetcher, ws));
  // What the system reads for the industry: a workspace with none of its own still hears through it.
  const system = useQuery(systemSummaryQuery(fetcher, ws)).data;
  const systemKinds = system?.kinds ?? [];
  const hasIndustry = Boolean(settings.data?.industryId);
  // Without an industry nothing is screened, so there is no match count to read.
  const matches = useQuery({ ...itemMatchCountQuery(fetcher, ws), enabled: hasIndustry });
  // The window ends at the screen's clock, so tests read the fixtures' day and the app its own.
  const radar = useQuery({ ...radarLeadsQuery(fetcher, ws, () => now), enabled: canReadLeads });
  const listening = useListening(ws);
  const day = useMemo(() => (radar.data ? radarLeads(radar.data, now) : null), [radar.data, now]);
  // The strip and the dust are extras: the radar draws without them, so this read never takes the screen.
  const activity = useQuery({ ...itemActivityQuery(fetcher, ws, () => now), enabled: canReadLeads });
  // A day without leads shows the newest older ones instead of an empty column.
  const quietDay = day !== null && !day.leads.length;
  const latest = useQuery({ ...latestLeadsQuery(fetcher, ws), enabled: canReadLeads && quietDay });
  const scene = useRef<HTMLDivElement>(null);
  const live = useRef<HTMLParagraphElement>(null);
  const entering = useArrivalChoreography({ scene, live, leads: day?.leads, now, me, filter });

  // A failed refetch keeps the last data on screen; only a read with nothing to show takes the screen.
  const failed = [sources, agents, accounts, counts, waiting, settings, matches, radar].filter((query) => query.isError && query.data === undefined);
  if (failed.length) {
    return (
      <ErrorState
        message={t('errors.load')}
        details={errorDetailsOf(failed[0]?.error)}
        onRetry={() => {
          for (const query of failed) void query.refetch();
        }}
      />
    );
  }
  if (!sources.data || !agents.data || !accounts.data || !counts.data || !waiting.data || !settings.data || (hasIndustry && !matches.data) || (canReadLeads && !radar.data) || !listening) {
    return <DashboardSkeleton />;
  }

  const matchCount = hasIndustry ? (matches.data?.industry ?? 0) : null;
  const gettingStarted = (
    <GettingStartedCard
      ws={ws}
      sources={sources.data.items}
      agents={agents.data.items}
      accounts={accounts.data.items}
      hasIndustry={hasIndustry}
      matches={matchCount ?? 0}
      counts={counts.data}
      system={system}
    />
  );
  if (!sources.data.items.length && !systemKinds.length) {
    return (
      <>
      {gettingStarted}
      <Empty className="border">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <RssIcon aria-hidden />
          </EmptyMedia>
          <EmptyTitle>{t('dashboard.empty.title')}</EmptyTitle>
          <EmptyDescription>{t('dashboard.empty.description')}</EmptyDescription>
        </EmptyHeader>
        {canAddSource ? (
          <EmptyContent>
            <LinkButton href={`/w/${ws}/sources?new=true`}>{t('common.addSource')}</LinkButton>
          </EmptyContent>
        ) : null}
        <SourcesPreview />
      </Empty>
      </>
    );
  }

  const sourceRows = sources.data.items;
  const sectors = day ? radarSectors(sourceRows, day.leads, systemKinds) : [];
  const summary = day ? radarSummary(day, me) : null;
  const quiet = sectors.filter((sector) => sector.quiet).map((sector) => sector.channel);
  // Leaving the filtered channel's last lead behind keeps the filter; the pill row still shows it.
  // A quiet channel can hold no lead, so it gets no pill unless every channel is quiet.
  const filterChannels = sectors.filter((sector) => !sector.quiet || quiet.length === sectors.length).map((sector) => sector.channel);
  const hours = day && activity.data ? activityHours(activity.data, day.leads) : null;
  const olderLeads = quietDay && latest.data ? latestLeads(latest.data) : [];
  const dockPool = day?.leads.length ? day.leads : olderLeads;
  return (
    <>
      <SourceHealthBanner ws={ws} sources={sourceRows} />
      {gettingStarted}
      {day && summary ? (
        <div ref={scene} className="@container flex flex-col gap-5">
          <p ref={live} aria-live="polite" className="sr-only" />
          <RadarHero
            ws={ws}
            summary={summary}
            anyHot={day.leads.some((lead) => radarTag(lead.score) === 'hot')}
            waiting={pendingLeads(waiting.data)}
            posted={counts.data.posted}
            matches={matchCount}
            items={sourceTotals(sourceRows).items}
          />
          <RadarFilters channels={filterChannels} counts={summary.byChannel} total={summary.day.count} more={summary.day.more} value={filter} onChange={setFilter} />
          {/* Leads, radar, what happens: three columns on a wide page; narrower, the leads take the row under the other two.
              On the wide page the leads column is as tall as the other two and scrolls inside, so it never sets the row's height. */}
          <div className="grid items-start gap-6 @4xl:grid-cols-[minmax(0,1fr)_22rem] @6xl:grid-cols-[18rem_minmax(0,1fr)_21rem]">
            <div className="order-last min-w-0 @4xl:col-span-2 @6xl:relative @6xl:order-none @6xl:col-span-1 @6xl:self-stretch">
              <div className="flex flex-col gap-3 @6xl:absolute @6xl:inset-0">
                {quietDay ? (
                  <RadarEmptyHelp
                    ws={ws}
                    read={hours ? activityTotals(hours) : null}
                    hasIndustry={hasIndustry}
                    caught={(radar.data?.items.length ?? 0) > 0}
                    quiet={quiet}
                    canManageSources={canAddSource}
                    canConfigure={canConfigure}
                  />
                ) : null}
                <RadarDock
                  ws={ws}
                  leads={dockLeads(dockPool, filter, quietDay ? OLDER_DOCK_SIZE : DOCK_SIZE)}
                  anyToday={dockPool.length > 0}
                  older={quietDay && olderLeads.length > 0}
                  sources={sourceRows}
                  now={now}
                  me={me}
                  litId={litId}
                  onLight={setLitId}
                  onOpen={open}
                  entering={entering}
                />
              </div>
            </div>
            <div className="radar-column relative flex min-w-0 flex-col items-center gap-10">
              {/* The radar leaves the corners of its column free; how to read it waits in one of them. */}
              <RadarLegend className="absolute top-0 right-0" />
              <RadarStage
                leads={day.leads}
                sectors={sectors}
                filter={filter}
                now={now}
                me={me}
                listening={listening}
                litId={litId}
                onLight={setLitId}
                onOpen={open}
                leadsHref={leadsHref}
                dust={activity.data ? dustSpecks(activity.data, sectors) : undefined}
                quietHref={canAddSource ? `/w/${ws}/sources?enabled=off` : null}
              />
              {hours ? <RadarActivity hours={hours} showMatches={hasIndustry} more={day.more} /> : null}
            </div>
            <div className="flex min-w-0 flex-col gap-3">
              <RadarFeed events={feedEvents(day.leads, sourceRows, now)} listening={listening} onOpen={open} leadsHref={leadsHref} />
              <RadarSources ws={ws} sources={sourceRows} leads={day.leads} now={now} canAdd={canAddSource} system={systemKinds} />
            </div>
          </div>
          <RadarLeadSheet ws={ws} me={me} leadId={openLead} at={openAt} onClose={() => void setOpenLead(null)} />
        </div>
      ) : null}
      <div className="grid items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <AttentionCard ws={ws} agents={agents.data.items} accounts={accounts.data.items} sources={sourceRows} now={now} />
        {sourceRows.length ? (
          <>
            <RecentRunsCard ws={ws} sources={sourceRows} now={now} />
            <ChannelCard ws={ws} sources={sourceRows} />
          </>
        ) : (
          // Only the system reads for this workspace: what it reads takes the place of the runs and channels.
          <SystemSummaryCard ws={ws} className="lg:col-span-1 xl:col-span-2" />
        )}
      </div>
    </>
  );
}
