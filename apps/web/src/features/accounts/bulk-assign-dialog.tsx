'use client';

import { BulkAssignInput, type BulkAssignResult, type SocialAccount } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { toast } from 'sonner';

import { ChannelChip } from '@/components/app/channel-chip';
import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { FieldGroup } from '@/components/ui/field';
import { useHubFetcher } from '@/data/data-source-context';
import { bulkAssignAccounts } from '@/data/hub/accounts';
import { agentsQuery, wsKey } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';

import { useAgentOptions } from './assignment-picker';

export interface BulkAssignDialogProps {
  ws: string;
  /** The checked accounts. */
  accounts: readonly SocialAccount[];
  onClose: () => void;
  /** The hub answered: the selection has done its job. */
  onAssigned: () => void;
}

/**
 * Assigns the checked accounts to one agent; the hub picks each account's profile. When it skips
 * some, the dialog stays open on the list of those, with why.
 */
export function BulkAssignDialog({ ws, accounts: checked, onClose, onAssigned }: BulkAssignDialogProps) {
  const t = useTranslations('accounts.bulk');
  const tc = useTranslations('common');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  // As checked when the dialog opened: the selection is cleared once the hub answers.
  const [accounts] = useState(checked);
  const agents = useQuery(agentsQuery(fetcher, ws));
  const options = useAgentOptions(agents.data?.items ?? []);
  const [picked, setPicked] = useState<string | null>(null);
  const agentId = picked ?? options[0]?.value ?? '';
  const [skipped, setSkipped] = useState<BulkAssignResult['skipped'] | null>(null);

  const input = BulkAssignInput.safeParse({ accountIds: accounts.map((account) => account.id), agentId });

  const assign = useMutation({
    mutationFn: (body: BulkAssignInput) => bulkAssignAccounts(fetcher, ws, body),
    onSuccess: (result) => {
      // With nothing assigned the list of skipped accounts says it all.
      if (result.assigned.length) toast(t('done', { count: result.assigned.length }));
      for (const key of ['accounts', 'agent-jobs']) void qc.invalidateQueries({ queryKey: wsKey(ws, key) }, { cancelRefetch: false });
      onAssigned();
      if (result.skipped.length) setSkipped(result.skipped);
      else onClose();
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (input.success && !assign.isPending) assign.mutate(input.data);
  };
  const handleOf = (id: string) => accounts.find((account) => account.id === id);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !assign.isPending) onClose();
      }}
    >
      <DialogContent showCloseButton={false}>
        {skipped ? (
          <div className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t('skippedTitle', { count: skipped.length })}</DialogTitle>
            </DialogHeader>
            <ul className="flex flex-col gap-2" aria-label={t('skippedTitle', { count: skipped.length })}>
              {skipped.map(({ accountId, reason }) => {
                const account = handleOf(accountId);
                return (
                  <li key={accountId} className="flex flex-col gap-0.5 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      {account ? <ChannelChip channel={account.platform} /> : null}
                      <b className="truncate font-semibold">{account?.handle ?? accountId.slice(0, 8)}</b>
                    </span>
                    <span className="text-muted-foreground">{t(`skipped.${reason}`)}</span>
                  </li>
                );
              })}
            </ul>
            <DialogFooter>
              <DialogClose render={<Button type="button" />}>{tc('close')}</DialogClose>
            </DialogFooter>
          </div>
        ) : (
          <form noValidate onSubmit={submit} className="flex flex-col gap-4">
            <DialogHeader>
              <DialogTitle>{t('title', { count: accounts.length })}</DialogTitle>
              <DialogDescription>{t('hint')}</DialogDescription>
            </DialogHeader>
            <FieldGroup>
              {agents.data && !options.length ? (
                <p className="text-muted-foreground text-sm">{t('noAgent')}</p>
              ) : (
                <FormField label={t('agent')}>
                  {(control) => (
                    <OptionSelect id={control.id} className="w-full" value={agentId} disabled={!agents.data} onValueChange={setPicked} options={options} />
                  )}
                </FormField>
              )}
              {assign.error ? <FormAlert>{describe(assign.error)}</FormAlert> : null}
            </FieldGroup>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="outline" disabled={assign.isPending} />}>{tc('cancel')}</DialogClose>
              <Button type="submit" disabled={!input.success} loading={assign.isPending}>
                {t('confirm')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
