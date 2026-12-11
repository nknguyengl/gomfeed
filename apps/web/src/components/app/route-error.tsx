'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useTransition } from 'react';

import { ErrorState } from '@/components/app/error-state';
import { LinkButton } from '@/components/app/link-button';
import { isHubError } from '@/data/hub/errors';
import { errorDetailsOf } from '@/lib/describe-error';

/**
 * A segment that threw while rendering. A FORBIDDEN from the browser says so; anything else (a
 * server error reaches here without its code) asks to try again, which renders the segment again
 * on the server and in the browser.
 */
export function RouteError({ error, reset }: { error: Error; reset: () => void }) {
  const t = useTranslations('errors');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  if (isHubError(error, 'FORBIDDEN')) return <ForbiddenState />;
  const retry = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <ErrorState message={t('load')} details={errorDetailsOf(error)} onRetry={pending ? undefined : retry}>
      <LinkButton variant="ghost" href="/app">
        {t('home')}
      </LinkButton>
    </ErrorState>
  );
}

/** What a page the role does not open shows: no retry, the way home. */
export function ForbiddenState() {
  const t = useTranslations('errors');
  return (
    <ErrorState title={t('forbiddenTitle')} message={t('forbidden')}>
      <LinkButton variant="ghost" href="/app">
        {t('home')}
      </LinkButton>
    </ErrorState>
  );
}
