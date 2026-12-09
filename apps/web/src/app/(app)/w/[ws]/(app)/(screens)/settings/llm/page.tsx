import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { serverFetcher } from '@/data/hub/server-fetcher';
import { llmProvidersQuery, llmProvidersTableQuery, llmRoutingQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { LlmSettings } from '@/features/settings/llm-settings';
import { SettingsPage } from '@/features/settings/settings-shell';
import { hubQueryFromUrl } from '@/lib/data-table-hub-query';
import { LLM_PROVIDERS_TABLE } from '@/lib/search-params';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settings.llm');
  return { title: t('title') };
}

export default async function LlmPage({ params, searchParams }: PageProps<'/w/[ws]/settings/llm'>) {
  const { ws } = await params;
  const { me } = await requirePermission(ws, 'llm:manage');
  // The hub runs every workspace on its own provider: the page does not exist.
  if (!me.workspaceLlm) notFound();
  const t = await getTranslations('settings.llm');
  const client = getQueryClient();
  const providers = hubQueryFromUrl(await searchParams, LLM_PROVIDERS_TABLE);
  // The routing form names providers from the whole list; the table reads its own page.
  await Promise.all([
    client.prefetchQuery(llmProvidersQuery(serverFetcher, ws)),
    client.prefetchQuery(llmProvidersTableQuery(serverFetcher, ws, providers)),
    client.prefetchQuery(llmRoutingQuery(serverFetcher, ws)),
  ]);
  return (
    <SettingsPage title={t('title')} description={t('description')} client={client}>
      <LlmSettings ws={ws} />
    </SettingsPage>
  );
}
