'use client';

import { type EnrollmentCreated, UserId } from '@gomfeed/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { PlusIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';
import { useState } from 'react';

import { CopyButton } from '@/components/app/copy-button';
import { FormAlert } from '@/components/app/form-alert';
import { FormField } from '@/components/app/form-field';
import { OptionSelect } from '@/components/app/option-select';
import { Panel } from '@/components/app/panel';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useHubFetcher } from '@/data/data-source-context';
import { createEnrollment } from '@/data/hub/agents';
import { meQuery, membersQuery } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime } from '@/lib/format';

const ME = 'me';

/**
 * Creates a one-time enrollment token. The token and its command live only in this component's
 * state: the mutation is reset as soon as it answers (nothing stays in the mutation cache), and
 * leaving or reloading the page drops them for good.
 */
export function EnrollPanel({ ws }: { ws: string }) {
  const t = useTranslations('agents.enroll');
  const format = useFormatter();
  const fetcher = useHubFetcher();
  const describe = useDescribeError();
  const me = useQuery(meQuery(fetcher)).data;
  const members = useQuery(membersQuery(fetcher, ws)).data;
  const [owner, setOwner] = useState<string>(ME);
  const [created, setCreated] = useState<EnrollmentCreated | null>(null);
  const enroll = useMutation({
    mutationFn: (ownerUserId: string | null) => createEnrollment(fetcher, ws, ownerUserId ? { ownerUserId: UserId.parse(ownerUserId) } : {}),
    gcTime: 0,
  });

  const options = [
    { value: ME, label: t('me', { email: me?.user.email ?? '' }) },
    ...(members?.members ?? [])
      .filter((member) => member.userId !== me?.user.id)
      .map((member) => ({ value: member.userId as string, label: `${member.user.name || member.user.email} (${member.user.email})` })),
  ];

  const submit = () => {
    setCreated(null);
    enroll.mutate(owner === ME ? null : owner, {
      onSuccess: (data) => {
        setCreated(data);
        enroll.reset();
      },
    });
  };

  return (
    <>
      <Panel className="p-4">
        <form
          className="flex flex-wrap items-end gap-3"
          aria-label={t('formLabel')}
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FormField label={t('owner')} className="min-w-56 flex-1">
            {(control) => <OptionSelect {...control} options={options} value={owner} onValueChange={setOwner} />}
          </FormField>
          <Button type="submit" loading={enroll.isPending}>
            <PlusIcon data-icon="inline-start" aria-hidden />
            {t('create')}
          </Button>
        </form>
        {enroll.error ? (
          <div className="mt-3">
            <FormAlert>{describe(enroll.error)}</FormAlert>
          </div>
        ) : null}
      </Panel>
      {/* Only Done closes it: the token cannot be shown again, so a stray click or Escape must not lose it. */}
      <Dialog
        open={created !== null}
        disablePointerDismissal
        onOpenChange={(open, details) => {
          if (!open && details.reason !== 'escape-key') setCreated(null);
        }}
      >
        {created ? (
          <DialogContent className="sm:max-w-xl" data-testid="enrollment" showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>{t('tokenTitle')}</DialogTitle>
              <DialogDescription>
                {t.rich('shownOnce', {
                  b: (chunks) => <b className="text-foreground font-semibold">{chunks}</b>,
                  expires: () => (
                    <time dateTime={created.expiresAt} data-testid="enrollment-expires">
                      {formatDateTime(format, created.expiresAt)}
                    </time>
                  ),
                })}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-2">
              <span className="text-muted-foreground text-sm">{t('runThis')}</span>
              <code className="bg-muted/40 rounded-lg border p-3 font-mono text-xs break-all" data-testid="enrollment-command">
                {created.command}
              </code>
              <span className="text-muted-foreground text-xs">
                {t('token')}{' '}
                <code className="font-mono break-all" data-testid="enrollment-token">
                  {created.token}
                </code>
              </span>
            </div>
            <DialogFooter>
              <CopyButton text={created.command} label={t('copyCommand')} />
              <CopyButton text={created.token} label={t('copyToken')} />
              <Button type="button" onClick={() => setCreated(null)}>
                {t('done')}
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
