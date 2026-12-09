import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { requireMe } from '@/data/session';
import { AcceptInvitation } from '@/features/identity/accept-invitation';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.invite');
  return { title: t('title') };
}

/** An invitation link; without a session, the login page that comes back here. */
export default async function InvitePage({ params }: PageProps<'/invite/[id]'>) {
  const { id } = await params;
  const me = await requireMe(`/invite/${encodeURIComponent(id)}`);
  return <AcceptInvitation invitationId={id} email={me.user.email} />;
}
