import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { getPublicConfig } from '@/data/hub/public-config';
import { serverFetcher } from '@/data/hub/server-fetcher';
import { getMe } from '@/data/session';
import { SignUpForm } from '@/features/identity/auth-forms';
import { authTarget } from '@/lib/safe-next';

const one = (value: string | string[] | undefined) => (typeof value === 'string' && value ? value : undefined);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('auth.signUp');
  return { title: t('title') };
}

/**
 * Creating an account; someone already signed in goes straight on to `next`. Anyone may sign up and
 * is signed in at once. A social sign-up the hub refused comes back here with `?error=`.
 */
export default async function SignUpPage({ searchParams }: PageProps<'/sign-up'>) {
  const params = await searchParams;
  const next = authTarget(params.next);
  if (await getMe()) redirect(next);
  const { socialProviders } = await getPublicConfig(serverFetcher);
  return <SignUpForm next={next} socialProviders={socialProviders} socialError={one(params.error)} />;
}
