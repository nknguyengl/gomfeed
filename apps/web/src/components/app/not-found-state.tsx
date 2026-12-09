import { CompassIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { LinkButton } from '@/components/app/link-button';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty';

/**
 * What a missing page shows, with the way back: the dashboard for a signed-in user, otherwise the
 * front page and the sign-in page, since the dashboard would only send them to sign in.
 */
export function NotFoundState({ signedIn }: { signedIn: boolean }) {
  const t = useTranslations('notFound');
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CompassIcon aria-hidden />
        </EmptyMedia>
        <EmptyTitle role="heading" aria-level={1}>{t('title')}</EmptyTitle>
        <EmptyDescription>{t('description')}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {signedIn ? (
          <LinkButton href="/app">{t('back')}</LinkButton>
        ) : (
          <div className="flex flex-wrap justify-center gap-2">
            <LinkButton href="/">{t('home')}</LinkButton>
            <LinkButton href="/login" variant="outline">
              {t('signIn')}
            </LinkButton>
          </div>
        )}
      </EmptyContent>
    </Empty>
  );
}
