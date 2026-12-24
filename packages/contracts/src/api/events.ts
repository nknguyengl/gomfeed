import { z } from 'zod';
import { AgentId, JobId, LeadId, MemberId, ReplyId, RunId, SocialAccountId, SourceId, UserId, WorkspaceId } from '../ids.ts';

/** Postgres channel every hub event is sent on (`pg_notify`), inside the tenant transaction. */
export const HUB_EVENTS_CHANNEL = 'hub_events';

/**
 * Events streamed to the SPA (`GET /api/w/:ws/events`) and to long-polls. They carry ids only:
 * a NOTIFY payload is not protected by RLS, so consumers re-read under their own tenant.
 * Later phases add members to this union; the events controller never changes.
 */
export const MemberRemovedEvent = z.strictObject({
  type: z.literal('member.removed'),
  workspaceId: WorkspaceId,
  memberId: MemberId,
  userId: UserId,
});
export type MemberRemovedEvent = z.infer<typeof MemberRemovedEvent>;

/** The stream may have missed events (listener reconnected): refetch everything of the workspace. */
export const ResyncEvent = z.strictObject({
  type: z.literal('resync'),
  workspaceId: WorkspaceId,
});
export type ResyncEvent = z.infer<typeof ResyncEvent>;

/** An agent came online (first poll after a gap), went offline (missed heartbeats) or was revoked. */
export const AgentStatusEvent = z.strictObject({
  type: z.literal('agent.status'),
  workspaceId: WorkspaceId,
  agentId: AgentId,
  status: z.enum(['online', 'offline', 'revoked']),
});
export type AgentStatusEvent = z.infer<typeof AgentStatusEvent>;

/** A job of `agentId` became ready or changed state; wakes that agent's long-poll. */
export const AgentJobEvent = z.strictObject({
  type: z.literal('agent.job'),
  workspaceId: WorkspaceId,
  agentId: AgentId,
  jobId: JobId,
});
export type AgentJobEvent = z.infer<typeof AgentJobEvent>;

/** A run of `sourceId` started or finished; the SPA refetches the source list. */
export const SourceRunEvent = z.strictObject({
  type: z.literal('source.run'),
  workspaceId: WorkspaceId,
  sourceId: SourceId,
  runId: RunId,
});
export type SourceRunEvent = z.infer<typeof SourceRunEvent>;

/** Items were inserted, edited or classified in the workspace. */
export const ItemsChangedEvent = z.strictObject({
  type: z.literal('items.changed'),
  workspaceId: WorkspaceId,
});
export type ItemsChangedEvent = z.infer<typeof ItemsChangedEvent>;

/** A lead was detected, scored, drafted, edited, claimed, released, approved, skipped or went stale. */
export const LeadChangedEvent = z.strictObject({
  type: z.literal('lead.changed'),
  workspaceId: WorkspaceId,
  leadId: LeadId,
});
export type LeadChangedEvent = z.infer<typeof LeadChangedEvent>;

/** A posting attempt or a write budget of the workspace changed; the SPA refetches outreach. */
export const OutreachChangedEvent = z.strictObject({
  type: z.literal('outreach.changed'),
  workspaceId: WorkspaceId,
});
export type OutreachChangedEvent = z.infer<typeof OutreachChangedEvent>;

/**
 * Needs an admin: the account was locked after a checkpoint (its pending writes were cancelled),
 * its agent has been offline for 30 minutes while writes wait, or its checkpoint was the one that
 * made the whole agent rest.
 */
export const AccountAlertEvent = z.strictObject({
  type: z.literal('account.alert'),
  workspaceId: WorkspaceId,
  accountId: SocialAccountId,
  alert: z.enum(['locked', 'agent_offline', 'agent_resting']),
});
export type AccountAlertEvent = z.infer<typeof AccountAlertEvent>;

/** Someone replied under a comment the workspace posted on `leadId`. */
export const ReplyNewEvent = z.strictObject({
  type: z.literal('reply.new'),
  workspaceId: WorkspaceId,
  replyId: ReplyId,
  leadId: LeadId,
});
export type ReplyNewEvent = z.infer<typeof ReplyNewEvent>;

/** The owner deleted the workspace: every member's stream delivers this, then ends. */
export const WorkspaceDeletedEvent = z.strictObject({
  type: z.literal('workspace.deleted'),
  workspaceId: WorkspaceId,
});
export type WorkspaceDeletedEvent = z.infer<typeof WorkspaceDeletedEvent>;

export const HubEvent = z.discriminatedUnion('type', [
  MemberRemovedEvent,
  ResyncEvent,
  AgentStatusEvent,
  AgentJobEvent,
  SourceRunEvent,
  ItemsChangedEvent,
  LeadChangedEvent,
  OutreachChangedEvent,
  AccountAlertEvent,
  ReplyNewEvent,
  WorkspaceDeletedEvent,
]);
export type HubEvent = z.infer<typeof HubEvent>;
export type HubEventType = HubEvent['type'];
