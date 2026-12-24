import type { Channel, LeadStatus, SocialPlatform } from '@gomfeed/contracts';

/** A lead as the approval rules see it. */
export interface ApprovalLead {
  status: LeadStatus;
  version: number;
  assignee: string | null;
  draftText: string | null;
  /** An assistant wrote the draft as it is and no person has looked at it since. */
  draftNeedsReview: boolean;
  channel: Channel;
}

/** The member acting; `mayTakeOver`: they hold `lead:configure` and may act on a lead someone else holds. */
export interface Approver {
  memberId: string;
  mayTakeOver: boolean;
  /** An assistant acts for the member: what it writes still needs a person's look. */
  assistant?: boolean;
}

/** `conflict` answers 409 (reload and retry), `bad_input` 400 (the request cannot work on this lead). */
export type Refusal = { kind: 'conflict'; message: string } | { kind: 'bad_input'; message: string };

/**
 * `claim`: the lead was in the pool and goes to the member with this change. `event` null: the
 * text is the current draft, so the draft does not change (a pool lead is still claimed). A person
 * saving an assistant's text as it is has looked at it, which is an edit.
 */
export type DraftEditPlan = { kind: 'apply'; status: LeadStatus; claim: boolean; event: 'drafted' | 'draft_edited' | null } | Refusal;
export type DecisionPlan = { kind: 'apply'; status: 'approved' | 'skipped' | 'posted'; claim: boolean; textChanged: boolean } | Refusal;

/** Statuses whose draft a member may write or change: nothing has been approved or sent yet. */
export const DRAFT_EDITABLE: readonly LeadStatus[] = ['detected', 'drafted', 'pending_approval'];
/** Statuses a member may approve: there is a draft to post (again, after a post that failed). */
export const APPROVABLE: readonly LeadStatus[] = ['drafted', 'pending_approval', 'failed'];
/** Statuses a member may skip: anything not approved yet, a low-scored lead without a draft included. */
export const SKIPPABLE: readonly LeadStatus[] = ['detected', 'drafted', 'pending_approval'];
/**
 * Statuses a member may mark posted by hand: a draft no agent was asked to post. The lead state
 * rules let more statuses become `posted`, but those moves are for late proof of an agent's
 * attempt; a person claiming a post there could be a second comment on the page.
 */
export const POSTABLE_BY_HAND: readonly LeadStatus[] = ['drafted', 'pending_approval'];

const STALE: Refusal = { kind: 'conflict', message: 'The lead changed since you loaded it; reload and try again' };
const HELD: Refusal = { kind: 'conflict', message: 'Someone else holds this lead' };

/** Version and holder checks shared by every change: a pool lead is claimed, another member's lead is refused. */
function hold(lead: ApprovalLead, approver: Approver, version: number): { claim: boolean } | Refusal {
  if (lead.version !== version) return STALE;
  if (lead.assignee === null) return { claim: true };
  if (lead.assignee === approver.memberId || approver.mayTakeOver) return { claim: false };
  return HELD;
}

const isRefusal = (value: { claim: boolean } | Refusal): value is Refusal => 'kind' in value;

/**
 * The member saves comment `text` at `version`; a `detected` lead gets its (first) draft and
 * becomes `drafted`. Saving the current draft as it is changes nothing but the holder,
 * unless the draft still needed a person's look and this is one.
 */
export function planDraftEdit(lead: ApprovalLead, approver: Approver, version: number, text: string): DraftEditPlan {
  const held = hold(lead, approver, version);
  if (isRefusal(held)) return held;
  if (!DRAFT_EDITABLE.includes(lead.status)) return { kind: 'bad_input', message: `The draft of a ${lead.status} lead can no longer change` };
  if (lead.status === 'detected') return { kind: 'apply', status: 'drafted', claim: held.claim, event: 'drafted' };
  const reviewed = lead.draftNeedsReview && !approver.assistant;
  return { kind: 'apply', status: lead.status, claim: held.claim, event: text === lead.draftText && !reviewed ? null : 'draft_edited' };
}

/** Platforms where typing Enter in the comment box sends the comment: the text must be one paragraph. */
const SINGLE_PARAGRAPH: readonly SocialPlatform[] = ['facebook', 'threads'];

/** TikTok is read-only: its leads are answered by hand, then marked posted. */
const HAND_ONLY: Refusal = { kind: 'bad_input', message: 'TikTok leads are answered by hand: mark the lead posted once you have commented' };

function lineBreakRefusal(platform: SocialPlatform, text: string): Refusal | null {
  if (!SINGLE_PARAGRAPH.includes(platform) || !/[\r\n]/.test(text)) return null;
  return { kind: 'bad_input', message: 'Facebook and Threads comments must be a single paragraph, without line breaks' };
}

export type DecisionRequest =
  /** `accountPlatform`: the platform of the account the member may post with; `text` replaces the draft (the same text is no edit). */
  | { action: 'approve'; version: number; accountPlatform: SocialPlatform; text?: string }
  | { action: 'skip'; version: number }
  /** `text`: what the member posted, replacing the draft (the same text is no edit). */
  | { action: 'posted_manually'; version: number; text?: string };

/** Approve, skip or mark posted by hand at `version`, under the holder rules of `planDraftEdit`. */
export function planDecision(lead: ApprovalLead, approver: Approver, request: DecisionRequest): DecisionPlan {
  const held = hold(lead, approver, request.version);
  if (isRefusal(held)) return held;
  switch (request.action) {
    case 'skip':
      if (!SKIPPABLE.includes(lead.status)) return { kind: 'bad_input', message: `A ${lead.status} lead can no longer be skipped` };
      return { kind: 'apply', status: 'skipped', claim: held.claim, textChanged: false };
    case 'posted_manually':
      return planManualPost(lead, held.claim, request.text);
    case 'approve':
      return planApproval(lead, held.claim, request);
  }
}

function planManualPost(lead: ApprovalLead, claim: boolean, requested: string | undefined): DecisionPlan {
  if (!POSTABLE_BY_HAND.includes(lead.status)) return { kind: 'conflict', message: `A ${lead.status} lead cannot be marked posted by hand` };
  const text = requested ?? lead.draftText;
  if (text === null || text.trim() === '') return { kind: 'bad_input', message: 'The lead has no comment that was posted' };
  return { kind: 'apply', status: 'posted', claim, textChanged: requested !== undefined && requested !== lead.draftText };
}

function planApproval(lead: ApprovalLead, claim: boolean, request: Extract<DecisionRequest, { action: 'approve' }>): DecisionPlan {
  if (lead.channel === 'tiktok') return HAND_ONLY;
  if (!APPROVABLE.includes(lead.status)) return { kind: 'bad_input', message: `A ${lead.status} lead cannot be approved` };
  const text = request.text ?? lead.draftText;
  if (text === null || text.trim() === '') return { kind: 'bad_input', message: 'The lead has no comment to post' };
  // `Channel` has platforms no account can log in to (bluesky); those never match.
  if (request.accountPlatform !== lead.channel) {
    return { kind: 'bad_input', message: `The account is on ${request.accountPlatform}, the post on ${lead.channel}` };
  }
  const lineBreak = lineBreakRefusal(request.accountPlatform, text);
  if (lineBreak) return lineBreak;
  return { kind: 'apply', status: 'approved', claim, textChanged: request.text !== undefined && request.text !== lead.draftText };
}

export type AutoApprovalPlan = { kind: 'apply'; text: string } | Refusal;

/**
 * Auto-post on `lead` with an account of `accountPlatform`: only a `drafted` lead nobody holds
 * (a member working on it decides), with a comment a person or the hub's own drafting wrote, on the
 * account's platform.
 */
export function planAutoApproval(lead: ApprovalLead, accountPlatform: SocialPlatform): AutoApprovalPlan {
  if (lead.channel === 'tiktok') return HAND_ONLY;
  if (lead.status !== 'drafted') return { kind: 'conflict', message: `A ${lead.status} lead is not auto-posted` };
  if (lead.assignee !== null) return { kind: 'conflict', message: 'A member holds this lead' };
  if (lead.draftText === null || lead.draftText.trim() === '') return { kind: 'bad_input', message: 'The lead has no comment to post' };
  if (lead.draftNeedsReview) return { kind: 'conflict', message: 'An assistant changed the draft and nobody has looked at it yet' };
  if (accountPlatform !== lead.channel) return { kind: 'bad_input', message: `The account is on ${accountPlatform}, the post on ${lead.channel}` };
  return lineBreakRefusal(accountPlatform, lead.draftText) ?? { kind: 'apply', text: lead.draftText };
}
