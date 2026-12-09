import { z } from 'zod';
import { IndustryId, WorkspaceId } from '../../ids.ts';
import { Timestamp } from '../common.ts';
import { IndustryProfileUpdate } from '../industries.ts';
import { SourceParams } from '../sources.ts';
import { SystemIndustry } from './industries.ts';

// The back office's writes. Each body is checked here, so the hub answers a malformed one with 400
// before any domain rule runs; the domain functions behind them (and the `hub system` CLI) parse
// the same schemas. Every write says why it is made.

/** Longest reason a back-office write takes; the audit prefixes it with the action, within 500. */
export const SYSTEM_REASON_MAX = 400;

/** Why a system admin writes: stored in the audit trail with the change. */
export const SystemReason = z.string().trim().min(3).max(SYSTEM_REASON_MAX);

const confirmed = { reason: SystemReason };

// Bodies.

/** `POST /api/system/workspaces/:id/restore`, `POST /api/system/industry-sources/:id/remove`, `POST /api/system/industries/:id/sources/sync`. */
export const ConfirmedBody = z.strictObject(confirmed);
export type ConfirmedBody = z.infer<typeof ConfirmedBody>;

/** `POST /api/system/industries/:id/review`. */
export const ReviewIndustryBody = z.strictObject({ decision: z.enum(['approved', 'rejected']), ...confirmed });
export type ReviewIndustryBody = z.infer<typeof ReviewIndustryBody>;

/** `PATCH /api/system/industries/:id`: the whole profile, as every workspace on it sends it to the model. */
export const UpdateIndustryBody = z.strictObject({ profile: IndustryProfileUpdate, ...confirmed });
export type UpdateIndustryBody = z.infer<typeof UpdateIndustryBody>;

/** `PATCH /api/system/industries/:id/priority`: an approved industry kept warm before any workspace picks it, or no longer. */
export const SetIndustryPriorityBody = z.strictObject({ priority: z.boolean(), ...confirmed });
export type SetIndustryPriorityBody = z.infer<typeof SetIndustryPriorityBody>;

/** `POST /api/system/industries/:id/retire`: `moveTo`, an approved industry its workspaces move to. */
export const RetireIndustryBody = z.strictObject({ moveTo: IndustryId.optional(), ...confirmed });
export type RetireIndustryBody = z.infer<typeof RetireIndustryBody>;

/** `POST /api/system/industries/:id/sources`. */
export const AddIndustrySourceBody = z.strictObject({
  channel: z.string().trim().min(1).max(32),
  action: z.string().trim().min(1).max(32),
  params: SourceParams,
  note: z.string().trim().min(1).max(200).optional(),
  ...confirmed,
});
export type AddIndustrySourceBody = z.infer<typeof AddIndustrySourceBody>;

/** `PATCH /api/system/industry-sources/:id`. */
export const SetIndustrySourceBody = z.strictObject({ enabled: z.boolean(), ...confirmed });
export type SetIndustrySourceBody = z.infer<typeof SetIndustrySourceBody>;

// Answers.

export const RestoredWorkspace = z.strictObject({ workspaceId: WorkspaceId, deletedAt: Timestamp });
export type RestoredWorkspace = z.infer<typeof RestoredWorkspace>;

export const UpdatedIndustry = z.strictObject({ industry: SystemIndustry, changed: z.array(z.string()) });
export type UpdatedIndustry = z.infer<typeof UpdatedIndustry>;

export const RetiredIndustry = z.strictObject({
  industry: SystemIndustry,
  /** Workspaces moved to `moveTo` (0 without it). */
  moved: z.number().int().min(0),
});
export type RetiredIndustry = z.infer<typeof RetiredIndustry>;

export const SyncedIndustrySources = z.strictObject({
  industryId: IndustryId,
  /** Workspaces subscribed to the industry's pool, which the catalog now serves. */
  workspaces: z.number().int().min(0),
});
export type SyncedIndustrySources = z.infer<typeof SyncedIndustrySources>;
