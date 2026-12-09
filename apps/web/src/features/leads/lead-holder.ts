import type { Lead, LeadStatus } from '@gomfeed/contracts';

/** Who holds a lead, seen from the signed-in member (null when the member list did not name them). */
export type Holder = 'none' | 'me' | 'other';

export function holderOf(lead: Pick<Lead, 'assignee'>, me: string | null): Holder {
  if (lead.assignee === null) return 'none';
  return me !== null && lead.assignee === me ? 'me' : 'other';
}

/** Statuses a member can still edit the draft of, approve or skip, and claim. */
export const OPEN_STATUSES: ReadonlySet<LeadStatus> = new Set(['detected', 'drafted', 'pending_approval']);
/** Statuses a lead can be approved from (it needs a draft); a failed post can be approved again. */
export const APPROVABLE_STATUSES: ReadonlySet<LeadStatus> = new Set(['drafted', 'pending_approval', 'failed']);
/** Statuses a member may mark posted by hand, as the hub allows: a draft no agent was asked to post. */
export const POSTABLE_BY_HAND_STATUSES: ReadonlySet<LeadStatus> = new Set(['drafted', 'pending_approval']);

/** Nobody holds it and it is still open. */
export function canClaim(lead: Pick<Lead, 'status' | 'assignee'>): boolean {
  return lead.assignee === null && OPEN_STATUSES.has(lead.status);
}
