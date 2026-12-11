import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { BrandMark } from '@gomfeed/web-kit/brand-mark';

import { getSupportUrl } from '@/data/support';
import { supportLinkProps } from '@/lib/support-link';

const FOOTER_LINK_CLASS = 'hover:text-foreground underline underline-offset-4 transition-colors';

/**
 * Sign-in, sign-up, the workspace picker and invitations: one card in the middle of the screen,
 * with the guides and the support channel (when the hub has one) below it.
 */
export default async function AuthLayout({ children }: { children: ReactNode }) {
  const t = await getTranslations('common');
  const supportUrl = await getSupportUrl();
  return (
    <main className="bg-muted/40 flex min-h-svh flex-col items-center justify-center gap-6 p-6">
      <div className="flex items-center gap-2 text-sm font-semibold">
        <BrandMark className="size-7" />
        {t('appName')}
      </div>
      <div className="w-full max-w-sm">{children}</div>
      <HelpLinks supportUrl={supportUrl} />
    </main>
  );
}

/** The foot of the signed-out pages: the guides and, when the hub has one (`HUB_SUPPORT_URL`), the support channel. */
function HelpLinks({ supportUrl }: { supportUrl: string | null }) {
  const t = useTranslations('help');
  return (
    <nav aria-label={t('linksLabel')} className="text-muted-foreground flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-xs">
      <Link href="/docs" className={FOOTER_LINK_CLASS}>
        {t('guides')}
      </Link>
      {supportUrl ? (
        <a {...supportLinkProps(supportUrl)} className={FOOTER_LINK_CLASS}>
          {t('support')}
        </a>
      ) : null}
    </nav>
  );
}
