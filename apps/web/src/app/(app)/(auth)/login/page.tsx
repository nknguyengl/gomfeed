import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getPublicConfig } from '@/data/hub/public-config';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { getMe } from '@/data/session';
import { SignInForm } from '@/features/identity/auth-forms';
import { authTarget } from '@/lib/safe-next';

const one = (value: string | string[] | undefined) => (typeof value === 'string' && value ? value : undefined);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.signIn');
  return { title: t('title') };
}

/**
 * Signing in; someone already signed in goes straight on to `next`. With mail, the form offers the
 * forgotten-password page. With the hub's social providers on, their buttons come first; a social
 * sign-in the hub refused comes back here with `?error=`, read as a message.
 */
export default async function LoginPage({ searchParams }: PageProps<'/login'>) {
  const params = await searchParams;
  const next = authTarget(params.next);
  if (await getMe()) redirect(next);
  const { mail, socialProviders } = await getPublicConfig(serverFetcher);
  return <SignInForm next={next} mail={mail} socialProviders={socialProviders} socialError={one(params.error)} />;
}
