import { dehydrate, HydrationBoundary, type QueryClient } from '@tanstack/react-query';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { PageHeader } from '@/components/app/page-header';
import { Skeleton } from '@/components/ui/skeleton';

import { SettingsNav } from './settings-nav';

/** The settings title and the links between settings pages, around the open page. */
export async function SettingsShell({ children }: { children: ReactNode }) {
  const t = await getTranslations('settings');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <div className="flex flex-col gap-6 lg:flex-row lg:gap-10">
        <aside className="lg:sticky lg:top-4 lg:w-56 lg:shrink-0 lg:self-start">
          <SettingsNav />
        </aside>
        <div className="flex min-w-0 flex-1 flex-col gap-6">{children}</div>
      </div>
    </>
  );
}

/** One settings page: its header, and what the server read for it handed to the client cache. */
export function SettingsPage({ title, description, action, client, children }: { title: string; description?: string; action?: ReactNode; client: QueryClient; children: ReactNode }) {
  return (
    <>
      <SettingsSectionHeader title={title} description={description} action={action} />
      <HydrationBoundary state={dehydrate(client)}>{children}</HydrationBoundary>
    </>
  );
}

/** The name of the open settings page and what it changes. */
export function SettingsSectionHeader({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <h2 className="text-h2 font-semibold tracking-tight">{title}</h2>
        {description ? <p className="text-muted-foreground text-sm">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

/** What a settings page shows while the server reads it; the links between pages stay usable. */
export async function SettingsLoading() {
  const t = await getTranslations('dataGrid');
  return (
    <div aria-busy="true" className="flex flex-col gap-4">
      <span role="status" className="sr-only">
        {t('loading')}
      </span>
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}
