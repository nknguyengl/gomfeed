'use client';

import { WORKSPACE_RETENTION_DAYS } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';

import { ConfirmDialog } from '@/components/app/confirm-dialog';
import { FormField } from '@/components/app/form-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useHubFetcher } from '@/data/data-source-context';
import { deleteWorkspace } from '@/data/hub/settings';
import { meQuery, settingsQuery } from '@/data/queries';
import { markDeletingHere, unmarkDeletingHere } from '@/lib/deleted-here';
import { errorDetailsOf, useDescribeError } from '@/lib/describe-error';
import { useCan } from '@/lib/permissions';
import { APP_HOME } from '@/lib/safe-next';

/**
 * The owner deletes the workspace, retyping its name. Shown only with
 * `organization:delete`; the hub locks the workspace at once and purges it after the retention period.
 */
export function DeleteWorkspaceCard({ ws }: { ws: string }) {
  const canDelete = useCan('organization:delete');
  const settings = useQuery(settingsQuery(useHubFetcher(), ws));
  if (!canDelete || !settings.data) return null;
  return <DeleteWorkspace ws={ws} name={settings.data.name} />;
}

function DeleteWorkspace({ ws, name }: { ws: string; name: string }) {
  const t = useTranslations('settings.workspace.delete');
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const router = useRouter();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typedName, setTypedName] = useState('');
  const nameMatches = typedName.trim() === name.trim();

  const remove = useMutation({
    mutationFn: () => deleteWorkspace(fetcher, ws, { name: typedName.trim() }),
    // The hub's event comes before its answer: this tab knows it is the one deleting.
    onMutate: () => markDeletingHere(ws),
    onError: () => unmarkDeletingHere(ws),
    onSuccess: async () => {
      toast(t('done', { name }));
      router.replace(APP_HOME);
      await qc.invalidateQueries({ queryKey: meQuery(fetcher).queryKey });
    },
  });

  const close = (next: boolean) => {
    if (next) return;
    setOpen(false);
    setTypedName('');
    remove.reset();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('title')}</CardTitle>
        <CardDescription>{t('description', { days: WORKSPACE_RETENTION_DAYS })}</CardDescription>
      </CardHeader>
      <CardContent>
        <Button type="button" variant="destructive" onClick={() => setOpen(true)} disabled={remove.isSuccess}>
          {t('open')}
        </Button>
      </CardContent>
      <ConfirmDialog
        open={open}
        onOpenChange={close}
        title={t('confirmTitle', { name })}
        description={t('confirmDescription', { name, days: WORKSPACE_RETENTION_DAYS })}
        confirmLabel={t('action')}
        danger
        pending={remove.isPending || remove.isSuccess}
        confirmDisabled={!nameMatches}
        error={remove.error ? describe(remove.error) : null} errorDetails={errorDetailsOf(remove.error)}
        onConfirm={() => remove.mutate()}
      >
        <FieldGroup>
          <FormField label={t('nameLabel', { name })}>
            {(control) => <Input {...control} autoComplete="off" spellCheck={false} value={typedName} onChange={(e) => setTypedName(e.target.value)} />}
          </FormField>
        </FieldGroup>
      </ConfirmDialog>
    </Card>
  );
}
