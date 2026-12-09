import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import { CircleHelpIcon } from 'lucide-react';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LinkButton } from '@/components/app/link-button';
import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { accountsQuery, membersQuery, outreachBudgetsTableQuery, outreachPostsQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { OutreachBudgets } from '@/features/outreach/outreach-budgets';
import { OutreachHistory } from '@/features/outreach/outreach-history';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { OUTREACH_BUDGETS_TABLE, OUTREACH_HISTORY_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('outreach');
  return { title: t('title') };
}

export default async function OutreachPage({ params, searchParams }: PageProps<'/w/[ws]/outreach'>) {
  const { ws } = await params;
  await requirePermission(ws, 'lead:read');
  const t = await getTranslations('outreach');
  const search = await searchParams;
  const history = hubQueryFromUrl(search, OUTREACH_HISTORY_TABLE);
  const budgets = hubQueryFromUrl(search, OUTREACH_BUDGETS_TABLE);
  const client = getQueryClient();
  // The account filter is named from the accounts list, and approvers from the members.
  await Promise.all([
    client.prefetchQuery(outreachPostsQuery(serverFetcher, ws, history)),
    client.prefetchQuery(outreachBudgetsTableQuery(serverFetcher, ws, budgets)),
    client.prefetchQuery(accountsQuery(serverFetcher, ws)),
    client.prefetchQuery(membersQuery(serverFetcher, ws)),
  ]);
  const action = (
    <LinkButton href={`/w/${ws}/outreach/unknown`} variant="outline">
      <CircleHelpIcon data-icon="inline-start" aria-hidden />
      {t('unknownLink')}
    </LinkButton>
  );
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} action={action} />
      <HydrationBoundary state={dehydrate(client)}>
        <div className="flex flex-col gap-6">
          <section className="flex flex-col gap-3" aria-labelledby="outreach-budgets-title">
            <h2 id="outreach-budgets-title" className="text-h2 font-semibold tracking-tight">
              {t('budgets.title')}
            </h2>
            <OutreachBudgets ws={ws} />
          </section>
          <section className="flex flex-col gap-3" aria-labelledby="outreach-history-title">
            <h2 id="outreach-history-title" className="text-h2 font-semibold tracking-tight">
              {t('history.title')}
            </h2>
            <OutreachHistory ws={ws} />
          </section>
        </div>
      </HydrationBoundary>
    </>
  );
}
