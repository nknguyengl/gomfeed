import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getPublicConfig } from '@/data/hub/public-config';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { ForgotPasswordForm } from '@/features/identity/mail-forms';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.forgotPassword');
  return { title: t('title') };
}

/** Asking for a password reset link; a hub without mail has none to send, so it is the login page. */
export default async function ForgotPasswordPage() {
  const { mail } = await getPublicConfig(serverFetcher);
  if (!mail) redirect('/login');
  return <ForgotPasswordForm />;
}
