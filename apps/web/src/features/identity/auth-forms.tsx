'use client';

import type { SocialProvider } from '@gomfeed/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { PasswordInput } from '@/components/app/password-input';
import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { authClient, authError, type BetterAuthError } from '@/lib/auth-client';
import { useDescribeError } from '@/lib/describe-error';
import { useFormErrorMap } from '@/lib/form-errors';
import { hardNavigate } from '@/lib/hard-navigate';
import { APP_HOME } from '@/lib/safe-next';

import { AuthCard } from './auth-card';
import { SocialButtons, socialErrorKey } from './social-buttons';

export const Email = z.email().max(254);
export const Password = z.string().min(8).max(128);

const SignInInput = z.object({ email: Email, password: z.string().min(1) });
type SignInInput = z.infer<typeof SignInInput>;

const SignUpInput = z.object({
  name: z.string().trim().min(1).max(100),
  email: Email,
  password: Password,
});
type SignUpInput = z.infer<typeof SignUpInput>;

export interface AuthFormProps {
  /** Where to go once signed in, already checked to be a path of this app. */
  next: string;
  /**
   * The hub sends mail (`mail` of `/api/public-config`): a forgotten password can be reset. Without
   * it, the page is not offered.
   */
  mail?: boolean;
  /** The social sign-in providers the hub has on (`socialProviders` of `/api/public-config`). */
  socialProviders?: readonly SocialProvider[];
  /** `?error=` of a social sign-in the hub sent back here, if any. */
  socialError?: string;
}

/** The message of a social sign-in refusal the hub sent back, or null without one. */
function useSocialErrorText(code: string | undefined): string | null {
  const t = useTranslations('auth.social.errors');
  return code ? t(socialErrorKey(code)) : null;
}

/** `/login` or `/sign-up`, carrying `next` along so switching forms keeps the way back. */
export function authHref(page: '/login' | '/sign-up', next: string): string {
  return next === APP_HOME ? page : `${page}?next=${encodeURIComponent(next)}`;
}

export const LINK_CLASS = 'text-link font-medium underline-offset-4 hover:underline';

const AUTH_ERROR_KEYS = [
  'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL',
  'INVALID_EMAIL_OR_PASSWORD',
  'TOO_MANY_REQUESTS',
] as const;
type AuthErrorKey = (typeof AUTH_ERROR_KEYS)[number];

/** A refusal of the auth server in the reader's language: its known codes in words, the rest like any hub error. */
export function useAuthErrorText(): (error: BetterAuthError, fallback: string) => string {
  const t = useTranslations('auth.errors');
  const describe = useDescribeError();
  return (error, fallback) => {
    // better-auth's rate limiter answers 429 without a code.
    const code = error.status === 429 ? 'TOO_MANY_REQUESTS' : error.code;
    return AUTH_ERROR_KEYS.includes(code as AuthErrorKey) ? t(code as AuthErrorKey) : describe(authError(error, fallback));
  };
}

export function SignInForm({ next, mail = false, socialProviders = [], socialError }: AuthFormProps) {
  const t = useTranslations('auth');
  const errorMap = useFormErrorMap();
  const errorText = useAuthErrorText();
  const [error, setError] = useState<string | null>(useSocialErrorText(socialError));
  // Set only once the hub said yes: a refusal leaves the form ready to send again.
  const [leaving, setLeaving] = useState(false);
  const { register, handleSubmit, formState } = useForm<SignInInput>({ resolver: zodResolver(SignInInput, { error: errorMap }) });
  const { errors } = formState;

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    const { error } = await authClient.signIn.email(values);
    if (error) return setError(errorText(error, t('signIn.failed')));
    setLeaving(true);
    // A full load: nothing the server or the router cached for no session stays.
    hardNavigate(next);
  });

  return (
    <AuthCard
      title={t('signIn.title')}
      description={t('signIn.description')}
      footer={
        <p>
          {t('signIn.noAccount')}{' '}
          <Link href={authHref('/sign-up', next)} className={LINK_CLASS}>
            {t('signIn.createOne')}
          </Link>
        </p>
      }
    >
      <SocialButtons providers={socialProviders} next={next} errorCallbackURL={() => authHref('/login', next)} onError={setError} />
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <FieldGroup>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <FormField label={t('fields.email')} error={errors.email?.message}>
            {(control) => <Input type="email" autoComplete="username" {...control} {...register('email')} />}
          </FormField>
          <FormField
            label={t('fields.password')}
            error={errors.password?.message}
            description={
              mail ? (
                <Link href="/forgot-password" className={LINK_CLASS}>
                  {t('signIn.forgotPassword')}
                </Link>
              ) : undefined
            }
          >
            {(control) => <PasswordInput autoComplete="current-password" {...control} {...register('password')} />}
          </FormField>
          <Button type="submit" loading={formState.isSubmitting || leaving}>
            {t('signIn.submit')}
          </Button>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}

/** Creating an account: the hub signs it in at once, mail or not, and the page goes on to `next`. */
export function SignUpForm({ next, socialProviders = [], socialError }: AuthFormProps) {
  const t = useTranslations('auth');
  const errorMap = useFormErrorMap();
  const errorText = useAuthErrorText();
  const [error, setError] = useState<string | null>(useSocialErrorText(socialError));
  // Set only once the hub said yes: a refusal leaves the form ready to send again.
  const [leaving, setLeaving] = useState(false);
  const { register, handleSubmit, formState } = useForm<SignUpInput>({ resolver: zodResolver(SignUpInput, { error: errorMap }) });
  const { errors } = formState;

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    const { error } = await authClient.signUp.email(values);
    if (error) return setError(errorText(error, t('signUp.failed')));
    setLeaving(true);
    // A full load: nothing the server or the router cached for no session stays.
    hardNavigate(next);
  });

  return (
    <AuthCard
      title={t('signUp.title')}
      description={t('signUp.description')}
      footer={
        <p>
          {t('signUp.haveAccount')}{' '}
          <Link href={authHref('/login', next)} className={LINK_CLASS}>
            {t('signUp.signIn')}
          </Link>
        </p>
      }
    >
      <SocialButtons providers={socialProviders} next={next} errorCallbackURL={() => authHref('/sign-up', next)} onError={setError} />
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <FieldGroup>
          {error ? <FormAlert>{error}</FormAlert> : null}
          <FormField label={t('fields.name')} error={errors.name?.message}>
            {(control) => <Input autoComplete="name" {...control} {...register('name')} />}
          </FormField>
          <FormField label={t('fields.email')} error={errors.email?.message}>
            {(control) => <Input type="email" autoComplete="username" {...control} {...register('email')} />}
          </FormField>
          <FormField label={t('fields.password')} error={errors.password?.message}>
            {(control) => <PasswordInput autoComplete="new-password" {...control} {...register('password')} />}
          </FormField>
          <Button type="submit" loading={formState.isSubmitting || leaving}>
            {t('signUp.submit')}
          </Button>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}
