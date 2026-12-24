import { Injectable } from '@nestjs/common';
import { Channel, ErrorCode, JobId, JobState, Lead, LeadDetail, type LeadCounts, type LeadPage, type LeadQuery, type LeadStatus, type SkipKind } from '@gomfeed/contracts';
import { and, asc, desc, eq, gte, isNull, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { items } from '../../collect/system.ts';
import { postStateOf } from '../domain/post-state.ts';
import { canTransition, decideClaim, decideRelease, type ClaimDecision, type ReleaseDecision } from '../domain/lead-state.ts';
import { recordLeadEvent, revokeAccountApprovals, updateLead, type LeadChanges, type LeadEventInput, type LeadRow } from './lead-records.ts';
import { leadEvents, leads } from '../schema.ts';

const notFound = () => new HubHttpError(404, 'NOT_FOUND', 'No such lead in this workspace');

/** `detected_at` in UTC with microseconds: exact, so a page boundary never skips or repeats a lead. */
const detectedAtText = sql<string>`to_char(${leads.detectedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const CURSOR_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;

/** Page position: the last lead's score (null: unscored), detection time and id. */
const Cursor = z.tuple([
  z.number().min(0).max(1).nullable(),
  z.string().refine((s) => CURSOR_TIME.test(s) && !Number.isNaN(Date.parse(s))),
  z.uuid(),
]);
type Cursor = z.infer<typeof Cursor>;

const encodeCursor = (cursor: Cursor): string => Buffer.from(JSON.stringify(cursor)).toString('base64url');

function decodeCursor(raw: string): Cursor {
  try {
    const parsed = Cursor.safeParse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through: a cursor is opaque, anything we did not issue is bad input.
  }
  throw new HubHttpError(400, 'BAD_INPUT', 'Invalid cursor');
}

/**
 * After the cursor in "score descending, unscored last, then newest" order, or in "newest first"
 * order when `recent` (the cursor's score is then ignored).
 */
function afterCursor([score, at, id]: Cursor, recent: boolean): SQL {
  const older = sql`(${leads.detectedAt}, ${leads.id}) < (${at}::timestamptz, ${id}::uuid)`;
  if (recent) return older;
  if (score === null) return sql`(${leads.score} is null and ${older})`;
  return sql`(${leads.score} < ${score}::real or (${leads.score} = ${score}::real and ${older}) or ${leads.score} is null)`;
}

/**
 * Facts of the lead's latest posting attempt. The outreach tables are read by name: the outreach
 * module builds on leads, so this module cannot import its schema.
 */
const PostRow = z
  .object({
    jobId: JobId,
    attempt: z.number().int().nullable(),
    jobState: JobState,
    reservation: z.enum(['held', 'used', 'released', 'extra']).nullable(),
    notBefore: z.string(),
    observedUrl: z.string().nullable(),
    outputUrl: z.string().nullable(),
    commentUrl: z.string().nullable(),
    verified: z.boolean(),
    posted: z.boolean(),
    error: z.object({ code: z.string(), message: z.unknown() }).nullable(),
  })
  .nullable();

const postFacts = sql<unknown>`(select json_build_object(
    'jobId', j.id, 'attempt', r.attempt, 'jobState', j.state, 'reservation', r.state, 'notBefore', j.not_before,
    'observedUrl', j.observed_url, 'outputUrl', j.output->>'commentUrl', 'commentUrl', c.comment_url,
    'posted', c.id is not null, 'verified', c.verified_at is not null, 'error', j.error)
  from agent_jobs j
  left join budget_reservations r on r.job_id = j.id
  left join posted_comments c on c.job_id = j.id
  where j.id = ${leads.postJobId})`;

function toPost(raw: unknown, attempt: number): Lead['post'] {
  const row = PostRow.parse(raw);
  if (!row) return null;
  const code = row.error ? ErrorCode.safeParse(row.error.code) : null;
  return {
    jobId: row.jobId,
    attempt: row.attempt ?? Math.max(attempt, 1),
    state: postStateOf({ jobState: row.jobState, reservation: row.reservation, posted: row.posted, verified: row.verified }),
    notBefore: new Date(row.notBefore).toISOString(),
    commentUrl: row.commentUrl ?? row.observedUrl ?? row.outputUrl,
    error: row.error ? { code: code?.success ? code.data : 'INTERNAL', message: String(row.error.message ?? '') } : null,
  };
}

const leadColumns = {
  lead: leads,
  detectedAtText,
  post: postFacts,
  item: {
    id: items.id,
    channel: items.channel,
    url: items.url,
    author: items.author,
    text: items.text,
    postedAt: items.postedAt,
  },
  sourceIds: sql<string[]>`(select coalesce(array_agg(s.source_id::text order by s.first_seen_at, s.source_id), '{}'::text[]) from item_sources s where s.item_id = ${leads.itemId})`,
};

type LeadViewRow = {
  lead: LeadRow;
  item: { id: string; channel: string; url: string; author: string | null; text: string; postedAt: Date | null };
  sourceIds: string[];
  post: unknown;
};

function toLead({ lead, item, sourceIds, post }: LeadViewRow): Lead {
  return Lead.parse({
    id: lead.id,
    version: lead.version,
    status: lead.status,
    item: { ...item, postedAt: item.postedAt?.toISOString() ?? null },
    sourceIds,
    score: lead.score,
    scoreBreakdown: lead.scoreBreakdown,
    scoreReason: lead.scoreReason,
    authorRecentlyContacted: lead.authorRecentlyContacted,
    assignee: lead.assigneeMemberId,
    claimedAt: lead.claimedAt?.toISOString() ?? null,
    draft:
      lead.draftText !== null && lead.draftedAt !== null
        ? {
            text: lead.draftText,
            model: lead.draftModel,
            promptVersion: lead.draftPromptVersion,
            draftedAt: lead.draftedAt.toISOString(),
            editedBy: lead.draftEditedBy,
            editedAt: lead.draftEditedAt?.toISOString() ?? null,
            needsReview: lead.draftNeedsReview,
          }
        : null,
    // The account is cleared when it is deleted; the lead then shows no approval to post with.
    // `approved_by` null with `approved_at` set: auto-post approved it.
    approval:
      lead.approvedAccountId !== null && lead.approvedAt !== null
        ? { accountId: lead.approvedAccountId, by: lead.approvedBy, at: lead.approvedAt.toISOString() }
        : null,
    manualPost:
      lead.manualPostedBy !== null && lead.manualPostedAt !== null ? { by: lead.manualPostedBy, at: lead.manualPostedAt.toISOString() } : null,
    skipKind: lead.status === 'skipped' ? lead.skipKind : null,
    post: toPost(post, lead.postAttempt),
    detectedAt: lead.detectedAt.toISOString(),
    updatedAt: lead.updatedAt.toISOString(),
  });
}

/** A lead as a member's decision sees it, locked until the end of the transaction. */
export interface LeadForDecision {
  id: string;
  version: number;
  status: LeadStatus;
  assignee: string | null;
  draftText: string | null;
  /** An assistant wrote the draft as it is and no person has looked at it since. */
  draftNeedsReview: boolean;
  channel: Channel;
  /** What posting needs: the post, its author key and the attempts so far. */
  itemId: string;
  postUrl: string;
  authorKey: string | null;
  postAttempt: number;
  /** The `write.comment` job of the latest attempt; null: never approved. */
  postJobId: string | null;
  score: number | null;
}

/**
 * What a draft edit or decision writes. `claimFor`: the lead was in the pool and goes to this
 * member; `draft`: the comment text and who wrote it or looked at it, a `person` or an `assistant` acting for
 * member `by` (a lead without a draft gets one, with no model);
 * `approval`: the account to post with and who approved (null: auto-post); `post`: the posting
 * attempt the approval queued; `manualPost`: the member who posted the comment themselves.
 * `events` are recorded in order with the change.
 */
export interface LeadDecisionWrite {
  status: LeadStatus;
  claimFor: string | null;
  draft: { text: string; by: string; source: 'person' | 'assistant' } | null;
  approval: { accountId: string; by: string | null } | null;
  post?: { attempt: number; jobId: string } | null;
  manualPost?: { by: string } | null;
  /** A skip the member said why of: `kind` and their reason, kept on the lead. */
  skip?: { kind: SkipKind | null; reason: string | null } | null;
  events: readonly LeadEventInput[];
}

/** Leads of the current workspace for the lead screens: listing, history, claim and release, and the writes of a decision. */
@Injectable()
export class LeadStore {
  constructor(private readonly tenant: TenantTx) {}

  private select() {
    return this.tenant.tx.select(leadColumns).from(leads).innerJoin(items, eq(items.id, leads.itemId));
  }

  /** `me` is the member asking (their `member.id`). */
  async list(query: LeadQuery, me: string): Promise<LeadPage> {
    const where: (SQL | undefined)[] = [];
    if (query.status) where.push(eq(leads.status, query.status));
    if (query.assignee === 'me') where.push(eq(leads.assigneeMemberId, me));
    else if (query.assignee === 'none') where.push(isNull(leads.assigneeMemberId));
    else if (query.assignee) where.push(eq(leads.assigneeMemberId, query.assignee));
    if (query.minScore !== undefined) where.push(gte(leads.score, query.minScore));
    if (query.channel) where.push(eq(items.channel, query.channel));
    if (query.since) where.push(gte(leads.detectedAt, new Date(query.since)));
    const recent = query.sort === 'recent';
    if (query.cursor) where.push(afterCursor(decodeCursor(query.cursor), recent));
    const order = recent ? [desc(leads.detectedAt), desc(leads.id)] : [sql`${leads.score} desc nulls last`, desc(leads.detectedAt), desc(leads.id)];
    const rows = await this.select()
      .where(and(...where))
      .orderBy(...order)
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map(toLead),
      nextCursor: rows.length > query.limit && last ? encodeCursor([last.lead.score, last.detectedAtText, last.lead.id]) : null,
    };
  }

  /** Counted over the same rows the list pages through. */
  async counts(): Promise<LeadCounts> {
    const [row] = await this.tenant.tx
      .select({
        total: sql<number>`count(*)::int`,
        posted: sql<number>`(count(*) filter (where ${leads.status} in ('posted', 'verified')))::int`,
        postedManually: sql<number>`(count(*) filter (where ${leads.status} in ('posted', 'verified') and ${leads.manualPostedAt} is not null))::int`,
      })
      .from(leads)
      .innerJoin(items, eq(items.id, leads.itemId));
    return { total: row?.total ?? 0, posted: row?.posted ?? 0, postedManually: row?.postedManually ?? 0 };
  }

  private async find(id: string): Promise<LeadViewRow | null> {
    const [row] = await this.select().where(eq(leads.id, id));
    return row ?? null;
  }

  async detail(id: string): Promise<LeadDetail> {
    const row = await this.find(id);
    if (!row) throw notFound();
    const events = await this.tenant.tx.select().from(leadEvents).where(eq(leadEvents.leadId, id)).orderBy(asc(leadEvents.at), asc(leadEvents.id));
    return LeadDetail.parse({
      lead: toLead(row),
      events: events.map((e) => ({ kind: e.kind, fromStatus: e.fromStatus, toStatus: e.toStatus, actor: e.actorMemberId, at: e.at.toISOString() })),
    });
  }

  /** The lead for a draft edit or decision, row-locked so concurrent decisions queue up; 404 when absent. */
  async forDecision(id: string): Promise<LeadForDecision> {
    const [row] = await this.select().where(eq(leads.id, id)).for('update', { of: leads });
    if (!row) throw notFound();
    return {
      id: row.lead.id,
      version: row.lead.version,
      status: row.lead.status,
      assignee: row.lead.assigneeMemberId,
      draftText: row.lead.draftText,
      draftNeedsReview: row.lead.draftNeedsReview,
      channel: Channel.parse(row.item.channel),
      itemId: row.item.id,
      postUrl: row.item.url,
      authorKey: row.lead.authorKey,
      postAttempt: row.lead.postAttempt,
      postJobId: row.lead.postJobId,
      score: row.lead.score,
    };
  }

  /**
   * Applies a decision planned on `lead` (from `forDecision`, so still locked at its version) and
   * returns the lead as it is now. The status edge is checked again here: a plan that breaks the
   * lead state rules is a bug, not a client error.
   */
  async applyDecision(lead: LeadForDecision, write: LeadDecisionWrite): Promise<Lead> {
    if (write.status !== lead.status && !canTransition(lead.status, write.status)) {
      throw new Error(`lead decision moves ${lead.status} to ${write.status}, which the lead state rules do not allow`);
    }
    const workspaceId = this.tenant.workspaceId;
    if (write.events.length === 0) {
      if (write.status !== lead.status || write.claimFor !== null || write.draft !== null || write.approval !== null) {
        throw new Error('a lead decision that changes the lead must record what happened');
      }
      // Nothing changed (e.g. the holder saved the draft as it was): no write, no new version.
      const current = await this.find(lead.id);
      if (!current) throw notFound();
      return toLead(current);
    }
    const now = new Date();
    const fresh = lead.draftText === null;
    // The holder working on the draft keeps the claim: the two-hour release counts from now.
    const holderEdits = write.draft !== null && lead.assignee === write.draft.by;
    const changes: LeadChanges = {
      status: write.status,
      ...(write.claimFor !== null && { assigneeMemberId: write.claimFor, claimedAt: now }),
      ...(holderEdits && { claimedAt: now }),
      ...(write.draft !== null && { draftText: write.draft.text, draftEditedBy: write.draft.by, draftEditedAt: now, draftNeedsReview: write.draft.source === 'assistant' }),
      ...(write.draft !== null && fresh && { draftModel: null, draftPromptVersion: null, draftedAt: now }),
      ...(write.approval !== null && { approvedAccountId: write.approval.accountId, approvedBy: write.approval.by, approvedAt: now }),
      ...(write.post && { postAttempt: write.post.attempt, postJobId: write.post.jobId }),
      ...(write.manualPost && { manualPostedBy: write.manualPost.by, manualPostedAt: now }),
      ...(write.skip && { skipKind: write.skip.kind, skipReason: write.skip.reason }),
    };
    const [first, ...rest] = write.events;
    const updated = await updateLead(this.tenant.tx, { id: lead.id, workspaceId, version: lead.version }, changes, first ?? null);
    // The row is locked since `forDecision`; a miss means the caller did not load it in this transaction.
    if (!updated) throw new HubHttpError(409, 'CONFLICT', 'The lead changed since you loaded it; reload and try again');
    for (const event of rest) await recordLeadEvent(this.tenant.tx, workspaceId, lead.id, event);
    const current = await this.find(lead.id);
    if (!current) throw notFound();
    return toLead(current);
  }

  /** Before `accountId` is deleted, in its transaction: its approved leads go back to `drafted`. */
  revokeAccountApprovals(accountId: string): Promise<number> {
    return revokeAccountApprovals(this.tenant.tx, this.tenant.workspaceId, accountId);
  }

  /** Takes the lead out of the pool for `member`; 409 `CONFLICT` when someone else holds it or it changed. */
  claim(id: string, member: string, version: number): Promise<Lead> {
    return this.change(id, version, (lead) => decideClaim(lead, member, version), {
      changes: { assigneeMemberId: member, claimedAt: new Date() },
      event: { kind: 'claimed', actor: member },
    });
  }

  /** Puts the lead back in the pool: its holder, or anyone with `lead:configure` (`mayReleaseAny`). */
  release(id: string, member: string, version: number, mayReleaseAny: boolean): Promise<Lead> {
    return this.change(id, version, (lead) => decideRelease(lead, member, version, mayReleaseAny), {
      changes: { assigneeMemberId: null, claimedAt: null },
      event: { kind: 'released', actor: member },
    });
  }

  private async change(
    id: string,
    version: number,
    decide: (lead: { status: LeadRow['status']; version: number; assignee: string | null }) => ClaimDecision | ReleaseDecision,
    write: { changes: Parameters<typeof updateLead>[2]; event: { kind: 'claimed' | 'released'; actor: string } },
  ): Promise<Lead> {
    const row = await this.find(id);
    if (!row) throw notFound();
    const { lead } = row;
    const decision = decide({ status: lead.status, version: lead.version, assignee: lead.assigneeMemberId });
    if (decision.kind === 'keep') return toLead(row);
    if (decision.kind === 'forbidden') throw new HubHttpError(403, 'FORBIDDEN', 'Only the member holding this lead, or an admin, can release it');
    if (decision.kind === 'conflict') throw new HubHttpError(409, 'CONFLICT', decision.message);
    const updated = await updateLead(this.tenant.tx, { id, workspaceId: this.tenant.workspaceId, version }, write.changes, {
      kind: write.event.kind,
      fromStatus: lead.status,
      toStatus: lead.status,
      actor: write.event.actor,
    });
    if (!updated) {
      // Another writer committed first (the UPDATE waited on its row lock, then saw a new version).
      const now = await this.find(id);
      const takenBy = now?.lead.assigneeMemberId;
      const message =
        write.event.kind === 'claimed' && takenBy && takenBy !== write.event.actor
          ? 'Someone else already claimed this lead'
          : 'The lead changed since you loaded it; reload and try again';
      throw new HubHttpError(409, 'CONFLICT', message);
    }
    const fresh = await this.find(id);
    if (!fresh) throw notFound();
    return toLead(fresh);
  }
}
