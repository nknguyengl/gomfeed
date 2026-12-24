'use client';

import { InboxIcon, MonitorDownIcon, PlusIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';

import { LinkButton } from '@/components/app/link-button';
import { PageHeader } from '@/components/app/page-header';
import { buttonVariants } from '@/components/ui/button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';
import { DashboardScreen } from '@/features/dashboard/dashboard-screen';
import { ListeningChip } from '@/features/dashboard/radar/listening-chip';
import { RadarClock } from '@/features/dashboard/radar/radar-clock';
import { LeadsScreen } from '@/features/leads/leads-screen';
import { AddSourceButton } from '@/features/sources/add-source-button';
import { SourcesScreen } from '@/features/sources/sources-screen';

import { DEMO_WORKSPACE_ID } from '../data/ids';
import { sitePath } from '../i18n';
import { DEMO_HOME } from '../routes';
import { useDemo } from '../shell/demo-context';

// The heads the web app's pages draw on its server, over the same screens.

export function OverviewPage() {
  const t = useTranslations();
  return (
    <>
      <PageHeader
        title={t('dashboard.title')}
        badge={<ListeningChip ws={DEMO_WORKSPACE_ID} />}
        description={<RadarClock />}
        action={
          <>
            <LinkButton variant="outline" href={`${DEMO_HOME}/sources?new=true`}>
              <PlusIcon data-icon="inline-start" aria-hidden />
              {t('common.addSource')}
            </LinkButton>
            <LinkButton href={`${DEMO_HOME}/leads?status=pending_approval`}>
              <InboxIcon data-icon="inline-start" aria-hidden />
              {t('dashboard.radar.openQueue')}
            </LinkButton>
          </>
        }
      />
      <DashboardScreen ws={DEMO_WORKSPACE_ID} />
    </>
  );
}

export function LeadsPage() {
  const t = useTranslations('leads');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <LeadsScreen ws={DEMO_WORKSPACE_ID} />
    </>
  );
}

export function SourcesPage() {
  const t = useTranslations('sources');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} action={<AddSourceButton />} />
      <SourcesScreen ws={DEMO_WORKSPACE_ID} />
    </>
  );
}

/** Opens `href` of the demo in this page's place, as the app's server redirects do. */
export function Redirect({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => router.replace(href), [router, href]);
  return null;
}

/** An app page the demo does not run, reached without a link the page can answer. */
export function AppOnlyPage() {
  const { locale, text } = useDemo();
  const words = text.appOnly;
  return (
    <Empty className="border">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <MonitorDownIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle>{words.title}</EmptyTitle>
        <EmptyDescription>{words.description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex-row justify-center">
        <LinkButton variant="outline" href={DEMO_HOME}>
          {words.overview}
        </LinkButton>
        <a href={sitePath(locale, '/download/')} className={buttonVariants()}>
          {words.download}
        </a>
      </EmptyContent>
    </Empty>
  );
}
