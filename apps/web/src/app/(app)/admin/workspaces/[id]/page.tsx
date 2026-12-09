import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { z } from 'zod';

import { PageHeader } from '@/components/app/page-header';
import { requireSystemAdmin } from '@/data/session';
import { WorkspaceDetail } from '@/features/admin/workspaces/workspace-detail';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.workspace');
  return { title: t('title') };
}

/**
 * One workspace. The hub records each read of it, so the server does not read it: the browser
 * reads it once when the page opens.
 */
export default async function AdminWorkspacePage({ params }: PageProps<'/admin/workspaces/[id]'>) {
  await requireSystemAdmin();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const t = await getTranslations('admin.workspace');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <WorkspaceDetail id={id.toLowerCase()} />
    </>
  );
}
