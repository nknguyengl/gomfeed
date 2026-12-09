import type { LeadEventKind, LeadStatus } from '@gomfeed/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../../platform/db/with-tenant.ts';
import { notify } from '../../../platform/nest/notify-hub.ts';
import { items } from '../../collect/system.ts';
import type { NotLeadExample } from '../domain/prompt-template.ts';
import { leadEvents, leads } from '../schema.ts';

export type LeadRow = typeof leads.$inferSelect;
export type LeadChanges = Partial<Omit<typeof leads.$inferInsert, 'id' | 'workspaceId' | 'itemId' | 'version' | 'detectedAt' | 'updatedAt'>>;

/** What happened to the lead, for `lead_events`. `actor` null: the hub. */
export interface LeadEventInput {
  kind: LeadEventKind;
  fromStatus: LeadStatus | null;
  toStatus: LeadStatus;
  actor: string | null;
}

/** Appends to the lead's history and tells the workspace's streams, in the caller's transaction. */
export async function recordLeadEvent(tx: Tx, workspaceId: string, leadId: string, event: LeadEventInput): Promise<void> {
  await tx.insert(leadEvents).values({
    workspaceId,
    leadId,
    kind: event.kind,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    actorMemberId: event.actor,
    // Wall-clock time, not the transaction's start: events of one transaction (detected, then
    // assigned) keep their order in the history.
    at: sql`clock_timestamp()`,
  });
  await notify(tx, { type: 'lead.changed', workspaceId, leadId });
}

/**
 * Compare-and-set: applies `changes` only if the lead is still at `version`, bumping it, and
 * records `event` with it. Null when the lead moved on (another writer won): the caller decides
 * whether that is a `CONFLICT` or a lead to skip.
 */
export async function updateLead(
  tx: Tx,
  lead: { id: string; workspaceId: string; version: number },
  changes: LeadChanges,
  event: LeadEventInput | null,
): Promise<LeadRow | null> {
  const [row] = await tx
    .update(leads)
    .set({
      ...changes,
      // Why a lead was skipped holds only while it is: a skipped lead posted after all was a customer.
      ...(changes.status !== undefined && changes.status !== 'skipped' && { skipKind: null, skipReason: null }),
      version: sql`${leads.version} + 1`,
      updatedAt: sql`now()`,
    })
    .where(and(eq(leads.id, lead.id), eq(leads.version, lead.version)))
    .returning();
  if (!row) return null;
  if (event) await recordLeadEvent(tx, lead.workspaceId, lead.id, event);
  else await notify(tx, { type: 'lead.changed', workspaceId: lead.workspaceId, leadId: lead.id });
  return row;
}

/**
 * Every lead held by or assigned to a member who is leaving goes back to the pool, with a
 * `released` event by the hub. The member row's deletion would otherwise clear the assignee but
 * not `claimed_at`, which `leads_claim_check` refuses.
 */
export async function releaseMemberLeads(tx: Tx, workspaceId: string, memberId: string): Promise<number> {
  const held = await tx.select().from(leads).where(eq(leads.assigneeMemberId, memberId)).for('update');
  let released = 0;
  for (const lead of held) {
    const done = await updateLead(tx, lead, { assigneeMemberId: null, claimedAt: null }, { kind: 'released', fromStatus: lead.status, toStatus: lead.status, actor: null });
    if (done) released++;
  }
  return released;
}

/**
 * Before a social account is deleted: every lead still `approved` with it goes back to `drafted`,
 * draft kept and approval cleared, with an `approval_revoked` event by the hub. The holder gets
 * a fresh claim time, so the lead is not released from under them at once. Leads further on
 * (dispatched, posted) keep their history; the foreign key clears their account.
 */
export async function revokeAccountApprovals(tx: Tx, workspaceId: string, accountId: string): Promise<number> {
  const approved = await tx
    .select()
    .from(leads)
    .where(and(eq(leads.approvedAccountId, accountId), eq(leads.status, 'approved')))
    .for('update');
  for (const lead of approved) {
    const changes: LeadChanges = {
      status: 'drafted',
      approvedAccountId: null,
      approvedBy: null,
      approvedAt: null,
      ...(lead.assigneeMemberId !== null && { claimedAt: new Date() }),
    };
    const done = await updateLead(tx, lead, changes, { kind: 'approval_revoked', fromStatus: 'approved', toStatus: 'drafted', actor: null });
    // The row is locked above: a miss is a bug, and the deletion must not leave the lead approved.
    if (!done) throw new Error(`could not take back the approval of lead ${lead.id}`);
  }
  return approved.length;
}

/**
 * The current workspace's posts its members marked "not a lead", newest skip first, with their
 * reasons: the detect prompt's examples. A post whose text is gone has nothing to show.
 */
export async function recentNotLeads(tx: Tx, limit: number): Promise<NotLeadExample[]> {
  const skippedAt = sql<Date>`(select max(${leadEvents.at}) from ${leadEvents} where ${leadEvents.leadId} = ${leads.id} and ${leadEvents.kind} = 'skipped')`;
  return tx
    .select({ text: items.text, reason: leads.skipReason })
    .from(leads)
    .innerJoin(items, eq(items.id, leads.itemId))
    .where(and(eq(leads.status, 'skipped'), eq(leads.skipKind, 'not_a_lead'), sql`length(btrim(${items.text})) > 0`))
    .orderBy(desc(skippedAt), desc(leads.id))
    .limit(limit);
}
