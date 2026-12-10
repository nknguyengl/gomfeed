import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getPublicConfig } from '@/data/hub/public-config';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { ResetPasswordForm } from '@/features/identity/mail-forms';

/** The page's query, as Next.js hands it. */
type SearchParams = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.resetPassword');
  return { title: t('title') };
}

/**
 * Setting a new password from a reset link's `?token=`: a reset mail's, or on a hub without mail the
 * link its operator issued (`hub system users reset-link`). A link without a token, or one better-auth
 * already refused (`?error=`), asks for a new link. A hub without mail and no token: the login page.
 */
export default async function ResetPasswordPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const { mail } = await getPublicConfig(serverFetcher);
  const { token, error } = await searchParams;
  if (!mail && (typeof token !== 'string' || !token)) redirect('/login');
  return <ResetPasswordForm token={typeof token === 'string' && token && !error ? token : null} mail={mail} />;
}
