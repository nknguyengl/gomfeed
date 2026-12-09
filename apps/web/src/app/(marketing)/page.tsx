import type { Metadata, Viewport } from 'next';
import { getTranslations } from 'next-intl/server';

import { requestOrigin } from '@/data/request-origin';
import { getSessionUserId } from '@/data/session';
import { getSupportUrl } from '@/data/support';
import { landingAccess } from '@/features/landing/landing-access';
import { LandingPage } from '@/features/landing/landing-page';

const OG_IMAGE = { url: '/landing/og.jpg', width: 1200, height: 630 };

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('landing.meta');
  const image = { ...OG_IMAGE, alt: t('ogAlt') };
  return {
    metadataBase: await requestOrigin(),
    title: { absolute: t('title') },
    description: t('description'),
    alternates: { canonical: '/' },
    openGraph: { type: 'website', siteName: 'Gom Feed', title: t('title'), description: t('description'), images: [image] },
    twitter: { card: 'summary_large_image', title: t('title'), description: t('description'), images: [image] },
  };
}

export const viewport: Viewport = { themeColor: 'rgb(253 252 250)' };

/** The front page for everyone: signed in, its calls to action open the app; signed out, they lead to signing up. */
export default async function HomePage() {
  const [userId, supportUrl] = await Promise.all([getSessionUserId(), getSupportUrl()]);
  return <LandingPage access={landingAccess(userId !== null)} supportUrl={supportUrl} />;
}
