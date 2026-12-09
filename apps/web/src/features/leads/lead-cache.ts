import type { Lead, LeadDetail } from '@gomfeed/contracts';
import type { QueryClient } from '@tanstack/react-query';

import type { HubFetcher } from '@/data/hub/fetcher';
import { leadDetailQuery, leadsKey } from '@/data/queries';

/**
 * A write the hub accepted: the open lead shows the lead it returned at once, then every lead
 * list and the history are read again.
 */
export function applyLead(qc: QueryClient, fetcher: HubFetcher, ws: string, updated: Lead): Promise<void> {
  qc.setQueryData<LeadDetail>(leadDetailQuery(fetcher, ws, updated.id).queryKey, (old) => (old ? { ...old, lead: updated } : old));
  return qc.invalidateQueries({ queryKey: leadsKey(ws) }, { cancelRefetch: false });
}
