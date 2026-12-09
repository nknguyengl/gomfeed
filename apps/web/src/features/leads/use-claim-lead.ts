'use client';

import type { Lead, LeadDetail } from '@gomfeed/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import { useHubFetcher } from '@/data/data-source-context';
import { isHubError } from '@/data/hub/errors';
import { claimLead } from '@/data/hub/leads';
import { leadDetailQuery, leadsKey } from '@/data/queries';

import { applyLead } from './lead-cache';

export type ClaimAction = 'claim' | 'release';

/**
 * Claim or Release a lead against the version on screen. A refused move is a race, not a failure:
 * the lead is read again and a toast says what happened, so `error` is left for other failures.
 */
export function useClaimLead(ws: string, lead: Lead, me: string | null) {
  const t = useTranslations('leads.detail');
  const tCommon = useTranslations('common');
  const fetcher = useHubFetcher();
  const qc = useQueryClient();
  const author = lead.item.author ?? tCommon('anonymous');

  return useMutation({
    mutationFn: (action: ClaimAction) => claimLead(fetcher, ws, lead, action),
    onSuccess: async (updated, action) => {
      toast(t(action === 'claim' ? 'claimed' : 'released', { author }));
      await applyLead(qc, fetcher, ws, updated);
    },
    onError: async (error, action) => {
      if (!isHubError(error, 'CONFLICT')) return;
      await qc.invalidateQueries({ queryKey: leadsKey(ws) }, { cancelRefetch: false });
      if (action === 'release') return void toast(t('releaseConflict'));
      const fresh = qc.getQueryData<LeadDetail>(leadDetailQuery(fetcher, ws, lead.id).queryKey)?.lead;
      const taken = fresh ? fresh.assignee !== null && fresh.assignee !== me : true;
      toast(t(taken ? 'claimTaken' : 'leadChanged'));
    },
  });
}
