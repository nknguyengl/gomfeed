import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

import { HubError } from '@/data/hub/errors';
import { useDescribeError } from '@/lib/describe-error';

/**
 * `useDescribeError` for the back office. A read that never reached the hub here is most often an
 * Access session that ran out: the browser refuses Access's redirect to its sign-in on a background
 * request, so the way out is a full page load, not waiting for the hub. The hub's own message
 * follows the words, since the back office is read by operators, not members.
 */
export function useAdminDescribeError(): (error: unknown) => string {
  const t = useTranslations('admin');
  const describe = useDescribeError();
  return useCallback(
    (error: unknown) => {
      if (!(error instanceof HubError)) return describe(error);
      if (error.status === 0) return t('reloadToSignIn');
      // Operators read the hub's own message too; members never see it.
      return error.message ? `${describe(error)} — ${error.message}` : describe(error);
    },
    [t, describe],
  );
}
