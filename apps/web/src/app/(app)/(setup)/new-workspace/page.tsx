import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { LinkButton } from '@/components/app/link-button';
import { requireMe } from '@/data/session';
import { SignOutButton } from '@/features/identity/sign-out-button';
import { NewWorkspaceOnboarding } from '@/features/onboarding/onboarding-screen';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('onboarding.setup');
  return { title: t('newTitle') };
}

/**
 * A new workspace's wizard: its name, then its onboarding, all in this tab; the workspace is created
 * only when the wizard saves, so one left halfway leaves nothing behind. A user who
 * has workspaces may go back to the list; one without any (a new account, a member removed from
 * their last, an owner whose only one was deleted, or the wrong account) sees who is signed in and
 * may sign out.
 */
export default async function NewWorkspacePage() {
  const me = await requireMe();
  const tw = await getTranslations('auth.workspaces');
  const exit =
    me.workspaces.length > 0 ? (
      <LinkButton href="/select-workspace" variant="ghost">
        {tw('backToList')}
      </LinkButton>
    ) : (
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground hidden max-w-64 truncate text-sm sm:inline">{me.user.email}</span>
        <SignOutButton />
      </div>
    );
  return <NewWorkspaceOnboarding exit={exit} />;
}
