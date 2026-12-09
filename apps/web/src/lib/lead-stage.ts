import { LEAD_STATUSES, type LeadStatus } from '@gomfeed/contracts';

/**
 * The status groups of the Leads filter. The hub filters by one status; a group is an interface
 * notion, so the screens filter by the set of statuses below.
 */
export const LEAD_STAGES = ['all', 'review', 'pending', 'posted', 'closed'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export type LeadGroup = Exclude<LeadStage, 'all'>;

/** Every status sits in exactly one group (lead-stage.test.ts checks the partition). */
export const STAGE_STATUSES = {
  review: ['detected', 'drafted'],
  pending: ['pending_approval'],
  posted: ['approved', 'dispatched', 'posted', 'verified'],
  closed: ['skipped', 'failed', 'unknown', 'stale'],
} as const satisfies Record<LeadGroup, readonly LeadStatus[]>;

export function statusesOfStage(stage: LeadStage): readonly LeadStatus[] {
  return stage === 'all' ? LEAD_STATUSES : STAGE_STATUSES[stage];
}

export function stageOfStatus(status: LeadStatus): LeadGroup {
  const group = (Object.keys(STAGE_STATUSES) as LeadGroup[]).find((g) =>
    (STAGE_STATUSES[g] as readonly LeadStatus[]).includes(status),
  );
  if (!group) throw new Error(`Lead status without a group: ${status}`);
  return group;
}
