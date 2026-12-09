'use client';

import type { MyWorkspace } from '@gomfeed/contracts';
import { useMutation } from '@tanstack/react-query';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { useHubFetcher } from '@/data/data-source-context';
import { createCliAuthorization } from '@/data/hub/agents';
import { useDescribeError } from '@/lib/describe-error';
import { hardNavigate } from '@/lib/hard-navigate';
import { APP_HOME } from '@/lib/safe-next';

import { AuthCard } from '../identity/auth-card';
import { type CliLoginRequest, cliCallbackUrl } from './cli-login-request';

const LINK_CLASS = 'text-link text-sm font-medium underline-offset-4 hover:underline';
const OS_NAMES = { darwin: 'macOS', win32: 'Windows' } as const;

/**
 * The member lets `gomfeed login` on one machine enroll an agent they own, in a workspace where
 * they manage agents. The code goes straight to the CLI's loopback and is not kept on the page.
 */
export function CliAuthorize({
  request,
  workspaces,
  email,
}: {
  request: CliLoginRequest | null;
  workspaces: readonly Pick<MyWorkspace, 'id' | 'name' | 'permissions'>[];
  email: string;
}) {
  const t = useTranslations('agents.cliAuthorize');
  const describe = useDescribeError();
  const fetcher = useHubFetcher();
  const allowed = workspaces.filter((w) => w.permissions.includes('agent:manage'));
  const [ws, setWs] = useState(allowed[0]?.id ?? '');
  // Which answer is on its way back to the CLI: that button keeps its spinner through the navigation.
  const [leaving, setLeaving] = useState<'allow' | 'deny' | null>(null);
  const approve = useMutation({
    mutationFn: (current: CliLoginRequest) => createCliAuthorization(fetcher, ws, { challenge: current.challenge, hostname: current.host, os: current.os }),
    onSuccess: ({ code }, current) => {
      setLeaving('allow');
      hardNavigate(cliCallbackUrl(current, { code }));
    },
  });

  const footer = <p>{t('signedInAs', { email })}</p>;
  if (!request) {
    return (
      <AuthCard title={t('title')} footer={footer}>
        <FormAlert>{t('invalid')}</FormAlert>
        <Link href={APP_HOME} className={LINK_CLASS}>
          {t('myWorkspaces')}
        </Link>
      </AuthCard>
    );
  }

  const deny = () => {
    setLeaving('deny');
    hardNavigate(cliCallbackUrl(request, { error: 'denied' }));
  };
  const busy = approve.isPending || leaving !== null;
  const allowing = approve.isPending || leaving === 'allow';
  const denying = leaving === 'deny';
  const machine = t.rich('machine', { host: request.host, os: OS_NAMES[request.os], b: (chunks) => <b>{chunks}</b> });

  return (
    <AuthCard title={t('title')} description={machine} footer={footer}>
      {allowed.length === 0 ? (
        <>
          <FormAlert>{t('noWorkspace')}</FormAlert>
          <div className="flex justify-end">
            <Button variant="outline" disabled={allowing} loading={denying} onClick={deny}>
              {t('cancel')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="text-sm">{t('body')}</p>
          <FormField label={t('workspace')}>
            {(field) => (
              <OptionSelect
                {...field}
                options={allowed.map((w) => ({ value: w.id as string, label: w.name }))}
                value={ws}
                onValueChange={setWs}
                disabled={busy}
              />
            )}
          </FormField>
          {approve.error ? <FormAlert>{describe(approve.error)}</FormAlert> : null}
          {leaving ? (
            <p role="status" className="text-muted-foreground text-sm">
              {t('returning')}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={allowing} loading={denying} onClick={deny}>
              {t('cancel')}
            </Button>
            <Button disabled={denying} loading={allowing} onClick={() => approve.mutate(request)}>
              {t('allow')}
            </Button>
          </div>
        </>
      )}
    </AuthCard>
  );
}
