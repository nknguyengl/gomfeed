import type { LeadStatus } from '@gomfeed/contracts';

/**
 * Where a lead may go from each status. The lead pipeline moves detected → drafted and anything
 * not yet approved → stale; a member's decision approves a drafted lead or skips one before it is
 * approved (a low-scored `detected` lead can be skipped without a draft); the hub takes an
 * approval back (approved → drafted) when its account is deleted or its post job is cancelled
 * before it started. Outreach follows the post job: approved → dispatched on start; dispatched →
 * posted | failed | unknown on its result (approved → failed when it failed before starting); a
 * found check verifies a posted or unknown lead; an unknown lead is resolved as posted or gets a
 * new attempt (approved); a failed lead may be approved again. Proof that an attempt posted (its
 * late result, a check, a person) always wins, whatever the lead did since: every status a lead
 * with an attempt can reach may become `posted`.
 */
const NEXT: Readonly<Record<LeadStatus, readonly LeadStatus[]>> = {
  detected: ['drafted', 'skipped', 'stale'],
  drafted: ['pending_approval', 'approved', 'skipped', 'stale', 'posted'],
  pending_approval: ['approved', 'skipped', 'stale', 'posted'],
  approved: ['drafted', 'dispatched', 'failed', 'posted'],
  dispatched: ['posted', 'failed', 'unknown'],
  posted: ['verified'],
  verified: [],
  skipped: ['posted'],
  failed: ['approved', 'posted'],
  unknown: ['posted', 'verified', 'failed', 'approved'],
  stale: ['posted'],
};

export function canTransition(from: LeadStatus, to: LeadStatus): boolean {
  return NEXT[from].includes(to);
}

/** Statuses a stale post moves out of: nothing has been sent for them yet. */
export const STALE_FROM: readonly LeadStatus[] = ['detected', 'drafted', 'pending_approval'];

/** Statuses in which a member may take a lead from the pool (nothing has been sent yet). */
const CLAIMABLE: readonly LeadStatus[] = ['detected', 'drafted', 'pending_approval', 'approved'];

/** An unworked claim on a lead still in one of these statuses goes back to the pool after `CLAIM_TTL_MS`. */
export const AUTO_RELEASE_FROM: readonly LeadStatus[] = ['detected', 'drafted'];
export const CLAIM_TTL_MS = 2 * 60 * 60 * 1000;

/** A lead as the claim rules see it. */
export interface ClaimState {
  status: LeadStatus;
  version: number;
  assignee: string | null;
}

/** `apply`: write the change at `version`; `keep`: nothing to change; `conflict`: refuse with the reason. */
export type ClaimDecision = { kind: 'apply' } | { kind: 'keep' } | { kind: 'conflict'; message: string };

/**
 * `member` takes the lead at `version` (what their screen showed). Claiming a lead you already
 * hold is a no-op whatever the version; a stale version or another holder is a conflict.
 */
export function decideClaim(lead: ClaimState, member: string, version: number): ClaimDecision {
  if (lead.assignee === member) return { kind: 'keep' };
  if (lead.assignee !== null) return { kind: 'conflict', message: 'Someone else already claimed this lead' };
  if (lead.version !== version) return { kind: 'conflict', message: 'The lead changed since you loaded it; reload and try again' };
  if (!CLAIMABLE.includes(lead.status)) return { kind: 'conflict', message: `A ${lead.status} lead can no longer be claimed` };
  return { kind: 'apply' };
}

/** `forbidden`: only the holder, or a member who may configure leads, releases a claim. */
export type ReleaseDecision = ClaimDecision | { kind: 'forbidden' };

/** `member` puts the lead back in the pool; `mayReleaseAny`: they hold `lead:configure`. */
export function decideRelease(lead: ClaimState, member: string, version: number, mayReleaseAny: boolean): ReleaseDecision {
  if (lead.assignee === null) return { kind: 'keep' };
  if (lead.assignee !== member && !mayReleaseAny) return { kind: 'forbidden' };
  if (lead.version !== version) return { kind: 'conflict', message: 'The lead changed since you loaded it; reload and try again' };
  return { kind: 'apply' };
}

/** Whether the 2-hour rule puts this claim back in the pool at `now`. */
export function claimExpired(lead: { status: LeadStatus; claimedAt: Date | null }, now: Date): boolean {
  return lead.claimedAt !== null && AUTO_RELEASE_FROM.includes(lead.status) && now.getTime() - lead.claimedAt.getTime() >= CLAIM_TTL_MS;
}

/** Whether a lead goes `stale` at `now`: its post is older than the workspace's `staleAfterHours`. */
export function isStale(lead: { status: LeadStatus; postedAt: Date }, staleAfterHours: number, now: Date): boolean {
  return STALE_FROM.includes(lead.status) && now.getTime() - lead.postedAt.getTime() > staleAfterHours * 60 * 60 * 1000;
}
