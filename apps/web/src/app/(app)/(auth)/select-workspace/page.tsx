import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { LinkButton } from '@/components/app/link-button';
import { requireMe } from '@/data/session';
import { AuthCard } from '@/features/identity/auth-card';
import { SignOutButton } from '@/features/identity/sign-out-button';
import { WorkspaceList } from '@/features/identity/workspace-list';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.workspaces');
  return { title: t('title') };
}

/**
 * The user's workspaces and a way to another. A new workspace is made in the setup frame:
 * `?create=1` (the switcher's "new workspace") and a user without any go straight there.
 */
export default async function SelectWorkspacePage({ searchParams }: PageProps<'/select-workspace'>) {
  const me = await requireMe();
  const { create } = await searchParams;
  if (create === '1' || me.workspaces.length === 0) redirect('/new-workspace');
  const t = await getTranslations('auth.workspaces');
  return (
    <AuthCard title={t('title')} description={t('signedInAs', { email: me.user.email })} footer={<SignOutButton />}>
      <WorkspaceList workspaces={me.workspaces} />
      <LinkButton href="/new-workspace" variant="outline">
        {t('createLink')}
      </LinkButton>
    </AuthCard>
  );
}
