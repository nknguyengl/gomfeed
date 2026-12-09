import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';

import { requireMe } from '@/data/session';
import { CliAuthorize } from '@/features/agents/cli-authorize';
import { parseCliLoginRequest } from '@/features/agents/cli-login-request';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('agents.cliAuthorize');
  return { title: t('title') };
}

/**
 * Where `gomfeed login` sends the browser. Without a session, the login page comes back here with
 * the query intact; a malformed query shows an error and nothing to approve.
 */
export default async function CliAuthorizePage({ searchParams }: PageProps<'/cli/authorize'>) {
  const me = await requireMe();
  const request = parseCliLoginRequest(await searchParams);
  return <CliAuthorize request={request} workspaces={me.workspaces} email={me.user.email} />;
}
