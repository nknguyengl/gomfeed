'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { CircleCheckIcon, MailCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';

import { ErrorAlert, FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { PasswordInput } from '@/components/app/password-input';
import { Alert, AlertDescription } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { attemptAuth, authClient } from '@/lib/auth-client';
import { AuthError } from '@/lib/auth-errors';
import { useFormErrorMap } from '@/lib/form-errors';
import { APP_HOME } from '@/lib/safe-next';

import { AuthCard } from './auth-card';
import { authHref, Email, LINK_CLASS, Password } from './auth-forms';

const EmailInput = z.object({ email: Email });
type EmailInput = z.infer<typeof EmailInput>;

const NewPasswordInput = z.object({ password: Password });
type NewPasswordInput = z.infer<typeof NewPasswordInput>;

/** Where the reset mail's link opens; the hub builds the link itself, this only names the page. */
const RESET_PAGE = '/reset-password';

/** A note that the request went through, announced when it appears. */
function SentNote({ children }: { children: string }) {
  return (
    <Alert variant="success" role="status">
      <MailCheckIcon aria-hidden />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

function BackToSignIn({ next = APP_HOME }: { next?: string }) {
  const t = useTranslations('auth');
  return (
    <Link href={authHref('/login', next)} className={LINK_CLASS}>
      {t('mail.backToSignIn')}
    </Link>
  );
}

/**
 * Asks for a password reset link. The hub answers the same whether or not the address has an
 * account, and so does this form: one sentence that says a link is on its way if there is one.
 */
export function ForgotPasswordForm() {
  const t = useTranslations('auth');
  const errorMap = useFormErrorMap();
  const [error, setError] = useState<Error | null>(null);
  const [sent, setSent] = useState(false);
  const { register, handleSubmit, formState } = useForm<EmailInput>({ resolver: zodResolver(EmailInput, { error: errorMap }) });
  const { errors } = formState;

  const onSubmit = handleSubmit(async ({ email }) => {
    setError(null);
    setSent(false);
    const failure = await attemptAuth(() => authClient.requestPasswordReset({ email, redirectTo: RESET_PAGE }), t('forgotPassword.failed'));
    if (failure) return setError(failure);
    setSent(true);
  });

  return (
    <AuthCard title={t('forgotPassword.title')} description={t('forgotPassword.description')} footer={<BackToSignIn />}>
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <FieldGroup>
          {error ? <ErrorAlert error={error} /> : null}
          {sent ? <SentNote>{t('forgotPassword.sent')}</SentNote> : null}
          <FormField label={t('fields.email')} error={errors.email?.message}>
            {(control) => <Input type="email" autoComplete="username" {...control} {...register('email')} />}
          </FormField>
          <Button type="submit" loading={formState.isSubmitting}>
            {t('forgotPassword.submit')}
          </Button>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}

/**
 * A reset link that is missing, expired or used: nothing to do here but ask for a new one. A hub
 * without mail sends none, so the way on is its operator.
 */
function ResetLinkInvalid({ mail }: { mail: boolean }) {
  const t = useTranslations('auth');
  return (
    <AuthCard title={t('resetPassword.title')} footer={<BackToSignIn />}>
      <FormAlert>{t('resetPassword.invalid')}</FormAlert>
      {mail ? (
        <Link href="/forgot-password" className={LINK_CLASS}>
          {t('resetPassword.requestNew')}
        </Link>
      ) : (
        <p className="text-sm text-muted-foreground">{t('resetPassword.askOperator')}</p>
      )}
    </AuthCard>
  );
}

/**
 * Sets a new password with the token of a reset link (a reset mail's, or one the hub's operator
 * issued). The hub signs out every session of the account on success, so the way on is the sign-in
 * page.
 */
export function ResetPasswordForm({ token, mail = true }: { token: string | null; mail?: boolean }) {
  const t = useTranslations('auth');
  const errorMap = useFormErrorMap();
  const [error, setError] = useState<Error | null>(null);
  const [state, setState] = useState<'form' | 'invalid' | 'done'>(token ? 'form' : 'invalid');
  const { register, handleSubmit, formState } = useForm<NewPasswordInput>({ resolver: zodResolver(NewPasswordInput, { error: errorMap }) });
  const { errors } = formState;

  const onSubmit = handleSubmit(async ({ password }) => {
    if (!token) return setState('invalid');
    setError(null);
    const failure = await attemptAuth(() => authClient.resetPassword({ newPassword: password, token }), t('resetPassword.failed'));
    if (failure instanceof AuthError && failure.authCode === 'INVALID_TOKEN') return setState('invalid');
    if (failure) return setError(failure);
    setState('done');
  });

  if (state === 'invalid') return <ResetLinkInvalid mail={mail} />;
  if (state === 'done') {
    return (
      <AuthCard title={t('resetPassword.title')}>
        <Alert variant="success" role="status">
          <CircleCheckIcon aria-hidden />
          <AlertDescription>{t('resetPassword.done')}</AlertDescription>
        </Alert>
        <Link href="/login" className={LINK_CLASS}>
          {t('resetPassword.signIn')}
        </Link>
      </AuthCard>
    );
  }

  return (
    <AuthCard title={t('resetPassword.title')} description={t('resetPassword.description')} footer={<BackToSignIn />}>
      <form onSubmit={(e) => void onSubmit(e)} noValidate>
        <FieldGroup>
          {error ? <ErrorAlert error={error} /> : null}
          <FormField label={t('resetPassword.newPassword')} error={errors.password?.message}>
            {(control) => <PasswordInput autoComplete="new-password" {...control} {...register('password')} />}
          </FormField>
          <Button type="submit" loading={formState.isSubmitting}>
            {t('resetPassword.submit')}
          </Button>
        </FieldGroup>
      </form>
    </AuthCard>
  );
}
