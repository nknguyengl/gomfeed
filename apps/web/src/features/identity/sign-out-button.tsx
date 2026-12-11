'use client';

import { useTranslations } from 'next-intl';

import { FormAlert } from '@/components/app/form-alert';
import { Button } from '@/components/ui/button';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useSignOut } from '@/lib/use-sign-out';

/** Signing out from a page outside a workspace; a failure is said above the button. */
export function SignOutButton({ next, label }: { next?: string; label?: string }) {
  const t = useTranslations('auth');
  const describe = useDescribeError();
  const signOut = useSignOut(next);
  return (
    <div className="flex flex-col items-center gap-2">
      {signOut.error ? <FormAlert details={errorDetailsOf(signOut.error)}>{t('signOutFailed', { message: describe(signOut.error) })}</FormAlert> : null}
      <Button variant="ghost" loading={signOut.isPending || signOut.isSuccess} onClick={() => signOut.mutate()}>
        {label ?? t('signOut')}
      </Button>
    </div>
  );
}
