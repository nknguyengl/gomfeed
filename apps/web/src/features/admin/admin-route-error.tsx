'use client';

import { useTranslations } from 'next-intl';

import { ErrorState } from '@/components/app/error-state';
import { RouteError } from '@/components/app/route-error';
import { Button } from '@/components/ui/button';
import { HubError } from '@/data/hub/errors';

/**
 * A back-office page that threw. One that never reached the hub is most often an Access session that
 * ran out, so it offers the full page load that signs in again; anything else is the app's error.
 */
export function AdminRouteError({ error, reset }: { error: Error; reset: () => void }) {
  const t = useTranslations('admin');
  if (error instanceof HubError && error.status === 0) {
    return (
      <ErrorState title={t('unreachableTitle')} message={t('reloadToSignIn')}>
        <Button onClick={() => window.location.reload()}>{t('reloadPage')}</Button>
      </ErrorState>
    );
  }
  return <RouteError error={error} reset={reset} />;
}
