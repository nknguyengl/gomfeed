import type { AccountAssignment, SocialAccount, UpdateSocialAccountInput } from '@gomfeed/contracts';

import { parseReadLimits, type ReadLimitsDraft, type ReadLimitsErrors, sameReadLimits } from './read-limits';

/** The longest handle or label the hub takes. */
export const TEXT_MAX = 100;

export const assignmentOf = (account: SocialAccount): AccountAssignment | null =>
  account.assignment ? { agentId: account.assignment.agentId, profile: account.assignment.profile } : null;

export const sameAssignment = (a: AccountAssignment | null, b: AccountAssignment | null) =>
  a === b || (a !== null && b !== null && a.agentId === b.agentId && a.profile === b.profile);

export interface EditDraft {
  label: string;
  assignment: AccountAssignment | null;
  limits: ReadLimitsDraft;
}

export type EditErrors = ReadLimitsErrors & { label?: 'tooLong' };

export type EditResult = { ok: true; patch: UpdateSocialAccountInput | null } | { ok: false; errors: EditErrors };

/** Only what changed goes to the hub; null when nothing did, so Save has nothing to send. */
export function buildAccountPatch(account: SocialAccount, draft: EditDraft): EditResult {
  const label = draft.label.trim() || null;
  const limits = parseReadLimits(draft.limits);
  const errors: EditErrors = limits.ok ? {} : { ...limits.errors };
  if (label && label.length > TEXT_MAX) errors.label = 'tooLong';
  if (!limits.ok || errors.label) return { ok: false, errors };

  const patch: UpdateSocialAccountInput = {};
  if (label !== account.label) patch.label = label;
  if (!sameAssignment(draft.assignment, assignmentOf(account))) patch.assignment = draft.assignment;
  if (!sameReadLimits(limits.value, account.readLimits)) patch.readLimits = limits.value;
  return { ok: true, patch: Object.keys(patch).length > 0 ? patch : null };
}
