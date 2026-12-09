import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/app/page-header';
import { requireSystemAdmin } from '@/data/session';
import { UsersScreen } from '@/features/admin/users/users-screen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('admin.users');
  return { title: t('title') };
}

/** Every account. The hub records each read of the list, so only the browser reads it. */
export default async function AdminUsersPage() {
  await requireSystemAdmin();
  const t = await getTranslations('admin.users');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <UsersScreen />
    </>
  );
}
