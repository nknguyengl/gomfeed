import { Inject, Injectable } from '@nestjs/common';
import type { DecideInput, DraftEditInput, Lead, MemberLinkChannel, PostAccount } from '@gomfeed/contracts';
import { recordAudit } from '../../../platform/audit.ts';
import { AuditedDenial } from '../../../platform/nest/audited-denial.ts';
import { HubHttpError } from '../../../platform/nest/error-filter.ts';
import { TenantTx } from '../../../platform/nest/tenant-transaction.ts';
import { SocialAccounts } from '../../accounts/index.ts';
import { LeadStore, type LeadEventInput, type LeadForDecision } from '../../leads/index.ts';
import { WriteBudget } from '../../outreach/index.ts';
import { planAutoApproval, planDecision, planDraftEdit, type Approver, type DecisionRequest, type Refusal } from '../domain/decide-rules.ts';
import { APPROVAL_CHANNELS, type ApprovalChannel } from './approval-channel.ts';

/** The signed-in member acting. `admin`: they hold `socialAccount:manage` and may post with any account. */
export interface ApprovalActor extends Approver {
  userId: string;
  admin: boolean;
  /** Where the member acted when not in the web app; recorded in the audit metadata. */
  channel?: MemberLinkChannel;
  /** The API key an assistant acts for the member with. What it writes is marked for a person's review. */
  apiKeyId?: string;
}

/** The audit metadata naming what the member acted through, when it is not the web app. */
const originOf = (actor: ApprovalActor) => ({
  ...(actor.channel && { channel: actor.channel }),
  ...(actor.apiKeyId && { via: 'mcp', apiKeyId: actor.apiKeyId }),
});

const approverOf = (actor: ApprovalActor): Approver => ({
  memberId: actor.memberId,
  mayTakeOver: actor.mayTakeOver,
  assistant: actor.apiKeyId !== undefined,
});

const draftBy = (actor: ApprovalActor, text: string) => ({ text, by: actor.memberId, source: actor.apiKeyId === undefined ? 'person' : 'assistant' }) as const;

function refuse(refusal: Refusal): never {
  if (refusal.kind === 'conflict') throw new HubHttpError(409, 'CONFLICT', refusal.message);
  throw new HubHttpError(400, 'BAD_INPUT', refusal.message);
}

/**
 * Draft edits and decisions on the leads of the current workspace. Everything of one change (the
 * compare-and-set lead write, its `lead_events` and `lead.changed` event, the audit entry and the
 * approval channels) happens in the request's tenant transaction.
 */
@Injectable()
export class LeadApproval {
  constructor(
    private readonly tenant: TenantTx,
    private readonly leads: LeadStore,
    private readonly accounts: SocialAccounts,
    private readonly budget: WriteBudget,
    @Inject(APPROVAL_CHANNELS) private readonly channels: readonly ApprovalChannel[],
  ) {}

  private audit(actor: ApprovalActor, action: string, leadId: string, metadata: Record<string, unknown>): Promise<void> {
    return recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'user', id: actor.userId },
      action,
      target: leadId,
      metadata: { memberId: actor.memberId, ...originOf(actor), ...metadata },
    });
  }

  /** A `claimed` event first when the change takes the lead from the pool. */
  private claimEvents(lead: LeadForDecision, actor: ApprovalActor, claim: boolean): LeadEventInput[] {
    return claim ? [{ kind: 'claimed', fromStatus: lead.status, toStatus: lead.status, actor: actor.memberId }] : [];
  }

  async editDraft(actor: ApprovalActor, id: string, input: DraftEditInput): Promise<Lead> {
    const lead = await this.leads.forDecision(id);
    const text = input.text.toWellFormed();
    const plan = planDraftEdit(lead, approverOf(actor), input.version, text);
    if (plan.kind !== 'apply') refuse(plan);
    const events = this.claimEvents(lead, actor, plan.claim);
    if (plan.event !== null) events.push({ kind: plan.event, fromStatus: lead.status, toStatus: plan.status, actor: actor.memberId });
    const updated = await this.leads.applyDecision(lead, {
      status: plan.status,
      claimFor: plan.claim ? actor.memberId : null,
      draft: plan.event === null ? null : draftBy(actor, text),
      approval: null,
      events,
    });
    if (plan.event !== null) {
      await this.audit(actor, 'lead.draft_edited', id, { fromStatus: lead.status, toStatus: plan.status, claimed: plan.claim, length: text.length });
    }
    return updated;
  }

  /**
   * Holds a budget slot for the approved text and queues its `write.comment` (a new attempt
   * each time the lead is approved). Refusals (409 `DUPLICATE`/`BUDGET_EXHAUSTED`/`CHECKPOINT`/
   * `AGENT_OFFLINE`/`WRITES_OFF`) roll the whole decision back.
   */
  private reserve(lead: LeadForDecision, text: string, accountId: string, approvedBy: string | null) {
    const attempt = lead.postAttempt + 1;
    return this.budget
      .reserve({ leadId: lead.id, itemId: lead.itemId, postUrl: lead.postUrl, authorKey: lead.authorKey, text, accountId, attempt, approvedBy, requireWrites: true })
      .then((reservation) => ({ attempt, jobId: reservation.jobId }));
  }

  /**
   * Approve, skip or mark posted by hand. An account the member may not post with is refused and
   * audited (`lead.decide_denied`); an approval also needs a free budget slot (see `reserve`). A
   * lead posted by hand enters the anti-spam records, but queues nothing and uses no slot.
   */
  async decide(actor: ApprovalActor, id: string, input: DecideInput): Promise<Lead> {
    const lead = await this.leads.forDecision(id);
    let account: PostAccount | undefined;
    let request: DecisionRequest;
    let text: string | undefined;
    switch (input.action) {
      case 'approve':
        [account] = await this.accounts.postAccounts(actor, input.accountId);
        if (!account) {
          throw new AuditedDenial('You may not post with this account', {
            actor: { type: 'user', id: actor.userId },
            action: 'lead.decide_denied',
            target: id,
            metadata: { reason: 'account', decision: 'approve', accountId: input.accountId, memberId: actor.memberId, ...originOf(actor) },
          });
        }
        text = input.text?.toWellFormed();
        request = { action: 'approve', version: input.version, accountPlatform: account.platform, ...(text !== undefined && { text }) };
        break;
      case 'posted_manually':
        text = input.text?.toWellFormed();
        request = { action: 'posted_manually', version: input.version, ...(text !== undefined && { text }) };
        break;
      case 'skip':
        request = { action: 'skip', version: input.version };
        break;
    }
    const plan = planDecision(lead, approverOf(actor), request);
    if (plan.kind !== 'apply') refuse(plan);

    const events: LeadEventInput[] = this.claimEvents(lead, actor, plan.claim);
    if (plan.textChanged) events.push({ kind: 'draft_edited', fromStatus: lead.status, toStatus: lead.status, actor: actor.memberId });
    events.push({ kind: input.action === 'posted_manually' ? 'posted_manually' : plan.status, fromStatus: lead.status, toStatus: plan.status, actor: actor.memberId });
    const finalText = text ?? lead.draftText ?? '';
    const post = account && plan.status === 'approved' ? await this.reserve(lead, finalText, account.id, actor.memberId) : null;
    if (input.action === 'posted_manually') {
      await this.budget.recordManualPost({ leadId: lead.id, itemId: lead.itemId, authorKey: lead.authorKey, text: finalText, postJobId: lead.postJobId });
    }
    const updated = await this.leads.applyDecision(lead, {
      status: plan.status,
      claimFor: plan.claim ? actor.memberId : null,
      draft: plan.textChanged && text !== undefined ? draftBy(actor, text) : null,
      approval: account ? { accountId: account.id, by: actor.memberId } : null,
      post,
      manualPost: input.action === 'posted_manually' ? { by: actor.memberId } : null,
      skip: input.action === 'skip' ? { kind: input.kind ?? null, reason: input.reason ? input.reason.toWellFormed() : null } : null,
      events,
    });

    switch (input.action) {
      case 'approve':
        await this.audit(actor, 'lead.approved', id, {
          fromStatus: lead.status,
          accountId: account?.id ?? null,
          via: account?.via ?? null,
          edited: plan.textChanged,
          claimed: plan.claim,
          attempt: post?.attempt ?? null,
          jobId: post?.jobId ?? null,
        });
        break;
      case 'posted_manually':
        await this.audit(actor, 'lead.posted_manually', id, { fromStatus: lead.status, edited: plan.textChanged, claimed: plan.claim, length: finalText.length });
        break;
      case 'skip':
        await this.audit(actor, 'lead.skipped', id, {
          fromStatus: lead.status,
          kind: input.kind ?? null,
          reason: input.reason ? input.reason.toWellFormed() : null,
          claimed: plan.claim,
        });
        break;
      default:
        // A new action must name its own audit entry, never fall into another's.
        throw new Error(`unaudited decision ${(input satisfies never as DecideInput).action}`);
    }
    for (const channel of this.channels) {
      await channel.decided({ workspaceId: this.tenant.workspaceId, lead: updated, action: input.action, memberId: actor.memberId });
    }
    return updated;
  }

  /**
   * Auto-post approves a drafted lead with the platform's auto account, through the same budget
   * and anti-spam checks; nobody holds the lead, so the event has no actor and the audit entry is
   * `system:auto`. Refusals throw like `decide` (the caller leaves the lead drafted).
   */
  async decideAuto(id: string, accountId: string): Promise<Lead> {
    const lead = await this.leads.forDecision(id);
    // The reservation locks the account row; a deletion racing this waits for the commit.
    const platform = await this.accounts.platformOf(accountId);
    if (!platform) throw new HubHttpError(404, 'NOT_FOUND', 'No such account in this workspace');
    const plan = planAutoApproval(lead, platform);
    if (plan.kind !== 'apply') refuse(plan);
    const post = await this.reserve(lead, plan.text, accountId, null);
    const updated = await this.leads.applyDecision(lead, {
      status: 'approved',
      claimFor: null,
      draft: null,
      approval: { accountId, by: null },
      post,
      events: [{ kind: 'approved', fromStatus: lead.status, toStatus: 'approved', actor: null }],
    });
    await recordAudit(this.tenant.tx, {
      workspaceId: this.tenant.workspaceId,
      actor: { type: 'system', id: 'auto' },
      action: 'lead.approved',
      target: id,
      metadata: { fromStatus: lead.status, accountId, via: 'auto', score: lead.score, attempt: post.attempt, jobId: post.jobId },
    });
    for (const channel of this.channels) {
      await channel.decided({ workspaceId: this.tenant.workspaceId, lead: updated, action: 'approve', memberId: null });
    }
    return updated;
  }

  /** The accounts the member may post with (`GET /post-accounts`). */
  postAccounts(actor: ApprovalActor): Promise<PostAccount[]> {
    return this.accounts.postAccounts(actor);
  }
}
