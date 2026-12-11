'use client';

import type { SocialProvider } from '@gomfeed/contracts';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldSeparator } from '@/components/ui/field';
import { isHubError } from '@/data/hub/errors';
import { attemptAuth, authClient } from '@/lib/auth-client';
import { UserFacingError } from '@/lib/user-facing-error';

/**
 * The provider's own logo, in its brand colours, from `public/brand`: the providers' branding rules
 * ask for it as it is, so it keeps its colours in either theme.
 */
function ProviderMark({ provider }: { provider: SocialProvider }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element -- a 16-unit vector logo needs no image pipeline
    <img src={`/brand/${provider}.svg`} alt="" width={16} height={16} decoding="async" />
  );
}

const NAMES: Record<SocialProvider, string> = { google: 'Google', facebook: 'Facebook' };

/**
 * `?error=` of a social sign-in the hub sent back, as a message key of `auth.social.errors`:
 * better-auth's own codes and the person cancelling at the provider. Any other value (it comes
 * from the URL) reads as a general failure and is never shown as it is.
 */
export function socialErrorKey(code: string) {
  switch (code) {
    case 'account_not_linked':
      return 'accountExists';
    case 'email_not_found':
      return 'noEmail';
    case 'access_denied':
      return 'cancelled';
    default:
      return 'failed';
  }
}

export interface SocialButtonsProps {
  /** The providers the hub has on (`socialProviders` of `/api/public-config`); none renders nothing. */
  providers: readonly SocialProvider[];
  /** Where to go once signed in, already checked to be a path of this app. */
  next: string;
  /** Where a refusal comes back to, keeping `next`: the page the buttons are on. */
  errorCallbackURL: () => string;
  /** A refusal of the sign-in request itself, in words. */
  onError: (error: unknown) => void;
}

/**
 * "Continue with Google / Facebook", above the email form. The provider sends the browser back to
 * the hub, which goes on to `next`, or to `errorCallbackURL` with `?error=`.
 */
export function SocialButtons({ providers, next, errorCallbackURL, onError }: SocialButtonsProps) {
  const t = useTranslations('auth.social');
  const [busy, setBusy] = useState<SocialProvider | null>(null);
  if (providers.length === 0) return null;

  async function start(provider: SocialProvider) {
    setBusy(provider);
    const failure = await attemptAuth(
      () => authClient.signIn.social({ provider, callbackURL: next, newUserCallbackURL: next, errorCallbackURL: errorCallbackURL() }),
      'Social sign-in failed',
    );
    // On success the page is already leaving for the provider; the buttons stay disabled.
    if (failure) {
      setBusy(null);
      // A refusal is told as the social sign-in failing; a failed fetch as the network's.
      onError(isHubError(failure, 'BUSY') ? failure : new UserFacingError(t('errors.failed')));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-2">
        {providers.map((provider) => (
          <Button key={provider} type="button" variant="outline" disabled={busy !== null} loading={busy === provider} onClick={() => void start(provider)}>
            <ProviderMark provider={provider} />
            {t('continueWith', { provider: NAMES[provider] })}
          </Button>
        ))}
      </div>
      <FieldSeparator>{t('or')}</FieldSeparator>
    </div>
  );
}
