'use client';

import { useQuery } from '@tanstack/react-query';
import { TriangleAlertIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { LinkButton } from '@/components/app/link-button';
import { Alert, AlertAction, AlertDescription } from '@/components/reui/alert';
import { Button } from '@/components/ui/button';
import { useHubFetcher } from '@/data/data-source-context';
import { accountsQuery } from '@/data/queries';
import { useCan } from '@/lib/permissions';
import { useHubEventsState } from '@/providers/hub-events-provider';
import { useWorkspace } from '@/providers/workspace-provider';

/**
 * The account alerts this tab received, above the screen, for whoever can manage the accounts:
 * each says what happened to which account and stays until dismissed.
 */
export function AccountAlerts() {
  const canManage = useCan('socialAccount:manage');
  const { alerts } = useHubEventsState();
  if (!canManage || alerts.length === 0) return null;
  return <AlertList />;
}

function AlertList() {
  const t = useTranslations('shell.accountAlerts');
  const ws = useWorkspace().id;
  const { alerts, dismiss } = useHubEventsState();
  const accounts = useQuery(accountsQuery(useHubFetcher(), ws)).data?.items ?? [];
  return (
    <section aria-label={t('label')} className="flex flex-col gap-2">
      {alerts.map((a) => {
        const account = accounts.find((x) => x.id === a.accountId);
        const handle = account ? `${account.handle} (${account.platform})` : '';
        return (
          <Alert key={`${a.accountId}:${a.alert}`} variant="warning" data-alert={a.alert}>
            <TriangleAlertIcon aria-hidden />
            <AlertDescription>{t(a.alert, { handle, known: account ? 'yes' : 'no' })}</AlertDescription>
            <AlertAction className="flex items-center gap-1">
              <LinkButton variant="outline" href={`/w/${ws}/accounts`}>
                {t('accounts')}
              </LinkButton>
              <Button type="button" variant="ghost" onClick={() => dismiss(a)}>
                {t('dismiss')}
              </Button>
            </AlertAction>
          </Alert>
        );
      })}
    </section>
  );
}
