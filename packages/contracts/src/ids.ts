import { z } from 'zod';

/**
 * Branded uuid ids. A plain string (or an id of another kind) does not type-check where a
 * branded id is expected, so a member id cannot be passed as a workspace id by mistake.
 * Parse at the boundary (`WorkspaceId.parse(input)`); inside the system pass the branded type.
 */
function uuidId<B extends string>() {
  return z.uuid().brand<B>();
}

export const WorkspaceId = uuidId<'WorkspaceId'>();
export type WorkspaceId = z.infer<typeof WorkspaceId>;

export const UserId = uuidId<'UserId'>();
export type UserId = z.infer<typeof UserId>;

export const MemberId = uuidId<'MemberId'>();
export type MemberId = z.infer<typeof MemberId>;

export const InvitationId = uuidId<'InvitationId'>();
export type InvitationId = z.infer<typeof InvitationId>;

export const AgentId = uuidId<'AgentId'>();
export type AgentId = z.infer<typeof AgentId>;

export const JobId = uuidId<'JobId'>();
export type JobId = z.infer<typeof JobId>;

export const ArtifactId = uuidId<'ArtifactId'>();
export type ArtifactId = z.infer<typeof ArtifactId>;

export const SocialAccountId = uuidId<'SocialAccountId'>();
export type SocialAccountId = z.infer<typeof SocialAccountId>;

export const EnrollmentId = uuidId<'EnrollmentId'>();
export type EnrollmentId = z.infer<typeof EnrollmentId>;

export const SourceId = uuidId<'SourceId'>();
export type SourceId = z.infer<typeof SourceId>;

export const ItemId = uuidId<'ItemId'>();
export type ItemId = z.infer<typeof ItemId>;

export const RunId = uuidId<'RunId'>();
export type RunId = z.infer<typeof RunId>;

export const LeadId = uuidId<'LeadId'>();
export type LeadId = z.infer<typeof LeadId>;

export const LlmProviderId = uuidId<'LlmProviderId'>();
export type LlmProviderId = z.infer<typeof LlmProviderId>;

export const ReplyId = uuidId<'ReplyId'>();
export type ReplyId = z.infer<typeof ReplyId>;

export const IndustryId = uuidId<'IndustryId'>();
export type IndustryId = z.infer<typeof IndustryId>;

export const ApiKeyId = uuidId<'ApiKeyId'>();
export type ApiKeyId = z.infer<typeof ApiKeyId>;
