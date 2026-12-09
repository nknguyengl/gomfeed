'use client';

import type { Lead } from '@gomfeed/contracts';
import { HandIcon, UndoIcon } from 'lucide-react';
import { useFormatter, useTranslations } from 'next-intl';

import { FormAlert } from '@/components/app/form-alert';
import { Button } from '@/components/ui/button';
import { useNow } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { useDescribeError } from '@/lib/describe-error';
import { formatDateTime, formatRelative } from '@/lib/format';
import { useCan } from '@/lib/permissions';

import { canClaim, holderOf } from './lead-holder';
import type { WorkspaceMembers } from './lead-members';
import { useClaimLead } from './use-claim-lead';

export interface LeadClaimProps {
  ws: string;
  lead: Lead;
  me: string | null;
  members: WorkspaceMembers;
}

/** Who holds the lead, and Claim or Release against the version on screen (see `useClaimLead`). */
export function LeadClaim({ ws, lead, me, members }: LeadClaimProps) {
  const t = useTranslations('leads.detail');
  const format = useFormatter();
  const now = useNow();
  const describe = useDescribeError();
  const mayClaim = useCan('lead:claim');
  const mayConfigure = useCan('lead:configure');
  const holder = holderOf(lead, me);

  const act = useClaimLead(ws, lead, me);

  const holderName = lead.assignee === null || holder === 'me' ? null : members.nameOf(lead.assignee);
  const holderText =
    holder === 'none'
      ? t('holder.none')
      : holder === 'me'
        ? t('holder.me')
        : holderName
          ? t('holder.named', { name: holderName })
          : t(members.loaded ? 'holder.former' : 'holder.other');
  const showClaim = mayClaim && canClaim(lead);
  const showRelease = lead.assignee !== null && ((mayClaim && holder === 'me') || mayConfigure);
  const failure = act.error && !isHubError(act.error, 'CONFLICT') ? describe(act.error) : null;

  return (
    <div className="flex flex-col gap-2 border-t pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          {holderText}
          {lead.assignee !== null && lead.claimedAt ? (
            <time dateTime={lead.claimedAt} title={formatDateTime(format, lead.claimedAt)} className="tabular-nums text-xs">
              {' · '}
              {formatRelative(format, lead.claimedAt, now)}
            </time>
          ) : null}
        </p>
        {showClaim ? (
          <Button disabled={act.isPending} loading={act.isPending && act.variables === 'claim'} onClick={() => act.mutate('claim')}>
            <HandIcon data-icon="inline-start" aria-hidden />
            {t('claim')}
          </Button>
        ) : showRelease ? (
          <Button variant="outline" disabled={act.isPending} loading={act.isPending && act.variables === 'release'} onClick={() => act.mutate('release')}>
            <UndoIcon data-icon="inline-start" aria-hidden />
            {t('release')}
          </Button>
        ) : null}
      </div>
      {failure ? <FormAlert>{failure}</FormAlert> : null}
    </div>
  );
}
