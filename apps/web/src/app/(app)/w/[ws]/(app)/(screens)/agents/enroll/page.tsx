import { dehydrate, HydrationBoundary } from '@tanstack/react-query';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { requestOrigin } from '@/data/request-origin';
import { membersQuery } from '@/data/queries';
import { getQueryClient } from '@/data/server-query-client';
import { requirePermission } from '@/data/session';
import { detectDesktopOs } from '@/features/agents/desktop-download';
import { EnrollPanel } from '@/features/agents/enroll-panel';
import { InstallPanel } from '@/features/agents/install-panel';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('agents.enroll');
  return { title: t('title') };
}

export default async function EnrollAgentPage({ params }: PageProps<'/w/[ws]/agents/enroll'>) {
  const { ws } = await params;
  await requirePermission(ws, 'agent:manage');
  const t = await getTranslations('agents.enroll');
  const client = getQueryClient();
  const [origin, h] = await Promise.all([requestOrigin(), headers(), client.prefetchQuery(membersQuery(serverFetcher, ws))]);
  const os = detectDesktopOs(h.get('sec-ch-ua-platform'), h.get('user-agent'));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <HydrationBoundary state={dehydrate(client)}>
        {/* The install guide is wider, for the pictures beside its steps; the rest keeps the form width. */}
        <div className="flex max-w-240 flex-col gap-4">
          {origin ? <InstallPanel origin={origin.origin} os={os} /> : null}
          <section className="flex max-w-2xl flex-col gap-3" aria-labelledby="enroll-headless-title">
            <div className="flex flex-col gap-1">
              <h2 id="enroll-headless-title" className="text-h2 font-semibold tracking-tight">
                {t('headlessTitle')}
              </h2>
              <p className="text-muted-foreground text-sm">{t('headlessDescription')}</p>
            </div>
            <EnrollPanel ws={ws} />
          </section>
          <p className="max-w-2xl text-sm">
            <Link href={`/w/${ws}/agents`} className="font-medium underline-offset-4 hover:underline">
              {t('back')}
            </Link>
          </p>
        </div>
      </HydrationBoundary>
    </>
  );
}
