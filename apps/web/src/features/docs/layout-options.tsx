import { LifeBuoy } from 'lucide-react';
import type { BaseLayoutProps, LinkItemType } from 'fumadocs-ui/layouts/shared';
import { getTranslations } from 'next-intl/server';
import { BrandLogo } from '@gomfeed/web-kit/brand-logo';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { getSupportUrl } from '@/data/support';

const isFacebook = (url: string) => /^https:\/\/([\w-]+\.)?facebook\.com\//i.test(url);

/** The guides' header: the mark back to the front page, the ways in, and the support channel when set. */
export async function docsLayoutOptions(): Promise<BaseLayoutProps> {
  const [t, help, supportUrl] = await Promise.all([getTranslations('docs'), getTranslations('help'), getSupportUrl()]);
  const links: LinkItemType[] = [
    { text: t('login'), url: '/login', secondary: true },
    { text: t('signUp'), url: '/sign-up', secondary: true },
  ];
  // Sits beside the theme switch at the foot of the sidebar, where it would otherwise be empty.
  if (supportUrl) {
    links.push({
      type: 'icon',
      text: help('support'),
      label: help('support'),
      url: supportUrl,
      external: !supportUrl.startsWith('mailto:'),
      icon: isFacebook(supportUrl) ? <BrandLogo name="facebook" /> : <LifeBuoy />,
    });
  }
  return {
    nav: {
      url: '/app',
      title: (
        <span className="inline-flex items-center gap-2 font-semibold" aria-label={t('home')}>
          <BrandMark className="size-6" />
          Gom Feed
        </span>
      ),
    },
    // Light, dark or the system's, as the app's account menu offers.
    themeSwitch: { mode: 'light-dark-system' },
    links,
  };
}
