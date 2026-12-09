'use client';

import type { SocialAccount } from '@gomfeed/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';

import { FormAlert } from '@/components/app/form-alert';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldTitle } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useHubFetcher } from '@/data/data-source-context';
import { setAccountGrant } from '@/data/hub/accounts';
import { membersQuery, wsKey } from '@/data/queries';
import { useDescribeError } from '@/lib/describe-error';

/**
 * One checkbox per member: checked members may post with this shared account. Each toggle saves at
 * once; the account comes from the list, so the boxes show the hub's answer once it is read again.
 */
export function GrantsList({ ws, account }: { ws: string; account: SocialAccount }) {
  const t = useTranslations('accounts.grants');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const describe = useDescribeError();
  const members = useQuery(membersQuery(fetcher, ws));
  const toggle = useMutation({
    mutationFn: ({ memberId, granted }: { memberId: string; granted: boolean }) => setAccountGrant(fetcher, ws, account.id, memberId, granted),
    // A grant decides which accounts a member may post with when approving.
    onSettled: () => Promise.all(['accounts', 'post-accounts'].map((key) => qc.invalidateQueries({ queryKey: wsKey(ws, key) }))),
  });

  return (
    <Field role="group" aria-label={t('title')}>
      <FieldTitle>{t('title')}</FieldTitle>
      <FieldDescription>{t('hint')}</FieldDescription>
      {members.isError ? <FormAlert>{describe(members.error)}</FormAlert> : null}
      {!members.data && !members.isError ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : null}
      {members.data?.members.map((member) => {
        const name = member.user.name ?? member.user.email;
        return (
          <Label key={member.id} className="font-normal">
            <Checkbox
              aria-label={t('member', { name, handle: account.handle })}
              checked={account.grants.some((id) => id === member.id)}
              disabled={toggle.isPending}
              onCheckedChange={(granted) => toggle.mutate({ memberId: member.id, granted })}
            />
            {name} <span className="text-muted-foreground text-xs">{member.user.email}</span>
          </Label>
        );
      })}
      {toggle.error ? <FormAlert>{describe(toggle.error)}</FormAlert> : null}
    </Field>
  );
}
