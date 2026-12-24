import type { LeadStatus, PostAccount } from '@gomfeed/contracts';
import { APPROVABLE, DRAFT_EDITABLE, SKIPPABLE } from '../../domain/decide-rules.ts';
import type { CallbackPayload } from './callback-codec.ts';

const POST_EXCERPT_MAX = 300;
const DRAFT_MAX_ON_CARD = 3000;
const NAME_MAX = 100;
/** The shortest limit of a chat app on a card's text, and room for what is not from outside (labels, link). */
const CARD_TEXT_MAX = 4096;
const CARD_FRAME = 400;
/** Accounts listed under "Other account…" at most. */
export const ACCOUNT_CHOICES_MAX = 6;

/** A lead as a card shows it. */
export interface CardLead {
  id: string;
  version: number;
  status: LeadStatus;
  score: number | null;
  /** The platform the post is on (an item channel). */
  channel: string;
  author: string | null;
  postText: string;
  postUrl: string;
  draftText: string | null;
  /** An assistant wrote the draft as it is and no person has looked at it since. */
  draftNeedsReview: boolean;
  assigneeMemberId: string | null;
  assigneeName: string | null;
}

/** The member a card is for, and what they may do now. */
export interface CardRecipient {
  memberId: string;
  canApprove: boolean;
  canEdit: boolean;
  /** Holds `lead:configure`: may act on a lead someone else holds. */
  mayTakeOver: boolean;
  /** Accounts the member may post with on the lead's platform. */
  accounts: readonly PostAccount[];
  /** The account the Approve button posts with (see `defaultAccount`), null when there is no single choice. */
  defaultAccount: PostAccount | null;
}

/** A card button: its label, and the (unsigned) payload it calls back with. */
export interface ButtonSpec {
  label: string;
  action: CallbackPayload;
}

/** What a card says about its lead, every external text already shortened (not escaped). */
export interface CardBody {
  status: LeadStatus;
  statusLabel: string;
  score: number | null;
  /** The post's author, null when unknown. */
  author: string | null;
  /** The platform the post is on. */
  platform: string;
  /** The start of the post, null when it has no text. */
  excerpt: string | null;
  /** The draft, null when there is none. */
  draft: string | null;
  /** The heading of the draft; it says when an assistant wrote it. */
  draftLabel: string;
  /** Who holds the lead, null when nobody does. */
  holder: string | null;
  /** A note under the card, null for none. */
  note: string | null;
  /** `<web origin>/w/<ws>/leads/<id>`. */
  webUrl: string;
}

/**
 * A card, independent of the chat app: its body (null: a revoked card whose lead is gone), its
 * rows of buttons, and whether an "Open on web" button goes under them.
 */
export interface CardPlan {
  body: CardBody | null;
  rows: ButtonSpec[][];
  webLink: boolean;
  /** The member's link went away: the card says so and has no buttons. */
  revoked: boolean;
}

export const STATUS_LABEL: Record<LeadStatus, string> = {
  detected: 'Detected',
  drafted: 'Drafted',
  pending_approval: 'Pending approval',
  approved: 'Approved',
  dispatched: 'Posting',
  posted: 'Posted',
  verified: 'Verified',
  skipped: 'Skipped',
  failed: 'Failed',
  unknown: 'Unknown result',
  stale: 'Stale',
};

/** At most `max` characters (by code point), with `suffix` when cut. */
export function cut(text: string, max: number, suffix: string): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max).join('').trimEnd()}${suffix}`;
}

/**
 * The account an Approve button posts with: the platform's auto-post account when the member may
 * use it, otherwise the member's only account of the platform; null when there is no single choice.
 */
export function defaultAccount(accounts: readonly PostAccount[], autoAccountId: string | null): PostAccount | null {
  const auto = autoAccountId === null ? undefined : accounts.find((a) => a.id === autoAccountId);
  if (auto) return auto;
  return accounts.length === 1 ? accounts[0]! : null;
}

export const handleOf = (account: PostAccount) => (account.handle.startsWith('@') ? account.handle : `@${account.handle}`);

/** Whether the recipient may still act on the lead: nobody else holds it, or they may take it over. */
function mayAct(lead: CardLead, recipient: CardRecipient): boolean {
  return lead.assigneeMemberId === null || lead.assigneeMemberId === recipient.memberId || recipient.mayTakeOver;
}

function bodyOf(lead: CardLead, webUrl: string, note: string | null): CardBody {
  const post = lead.postText.trim();
  const hasDraft = lead.draftText !== null && lead.draftText.trim() !== '';
  return {
    status: lead.status,
    statusLabel: STATUS_LABEL[lead.status],
    score: lead.score,
    author: lead.author ? cut(lead.author, NAME_MAX, '…') : null,
    platform: lead.channel,
    excerpt: post === '' ? null : cut(post, POST_EXCERPT_MAX, '…'),
    draft: hasDraft ? cut(lead.draftText!, DRAFT_MAX_ON_CARD, ' (truncated, open on web)') : null,
    draftLabel: lead.draftNeedsReview ? 'Draft (edited by AI, not reviewed yet):' : 'Draft:',
    holder: lead.assigneeName === null ? null : cut(lead.assigneeName, NAME_MAX, '…'),
    note,
    webUrl,
  };
}

/** The longest a chat app's escaping makes `text`: `&quot;` for Telegram, a backslash for Discord. */
function escapedLength(text: string): number {
  let length = 0;
  for (const char of text) length += /[&<>"]/.test(char) ? 6 : /[\\*_~`|#[\]()-]/.test(char) ? 2 : char.length;
  return length;
}

/**
 * Whether a member may approve the draft from a card. One an assistant wrote is approved only by
 * someone who sees all of it, so not when the card has to shorten or drop the draft.
 */
export function approvableFromChat(lead: CardLead): boolean {
  if (!lead.draftNeedsReview || lead.draftText === null) return true;
  if (Array.from(lead.draftText).length > DRAFT_MAX_ON_CARD) return false;
  const body = bodyOf(lead, '', null);
  const outside = [body.author, body.excerpt, body.draft, body.holder].reduce((sum, text) => sum + escapedLength(text ?? ''), 0);
  return outside + CARD_FRAME <= CARD_TEXT_MAX;
}

/**
 * The card of `lead` for `recipient`. Buttons only for what the member may do now: Approve with
 * the default account, Skip, Edit, and "Other account…" when they have several accounts on the
 * platform. A lead nobody may act on any more (decided, posting, held by someone else) shows its
 * state without buttons. Approve posts the full draft stored in the hub, not the shortened text; see
 * `approvableFromChat` for a draft that has to be approved on the web instead.
 */
export function planCard(lead: CardLead, recipient: CardRecipient, webUrl: string): CardPlan {
  const acting = mayAct(lead, recipient);
  const hasDraft = lead.draftText !== null && lead.draftText.trim() !== '';
  const mayApprove = acting && recipient.canApprove && hasDraft && APPROVABLE.includes(lead.status);
  const onWebOnly = mayApprove && !approvableFromChat(lead);
  const approvable = mayApprove && !onWebOnly;
  const skippable = acting && recipient.canApprove && SKIPPABLE.includes(lead.status);
  const editable = acting && recipient.canEdit && DRAFT_EDITABLE.includes(lead.status);
  const base = { leadId: lead.id, version: lead.version };

  const first: ButtonSpec[] = [];
  const second: ButtonSpec[] = [];
  if (approvable && recipient.defaultAccount) {
    const account = recipient.defaultAccount;
    first.push({ label: `Approve · ${handleOf(account)}`, action: { ...base, action: 'approve', accountId: account.id } });
  }
  if (skippable) first.push({ label: 'Skip', action: { ...base, action: 'skip' } });
  if (editable) second.push({ label: 'Edit', action: { ...base, action: 'edit' } });
  if (approvable && recipient.accounts.length >= 2) second.push({ label: 'Other account…', action: { ...base, action: 'accounts' } });

  const note = onWebOnly
    ? 'AI edited this draft and it is too long to show here in full: open it on the web to approve'
    : approvable && recipient.accounts.length === 0
      ? `No account you may post with on ${lead.channel}`
      : null;
  const rows = [first, second].filter((row) => row.length > 0);
  return { body: bodyOf(lead, webUrl, note), rows, webLink: rows.length > 0 || onWebOnly, revoked: false };
}

/** The account list a member opens with "Other account…": one Approve button per account, and Back. */
export function planAccountChoice(lead: CardLead, recipient: CardRecipient, webUrl: string): CardPlan {
  const card = planCard(lead, recipient, webUrl);
  if (card.rows.length === 0 || !recipient.canApprove || !mayAct(lead, recipient) || !approvableFromChat(lead)) return card;
  const base = { leadId: lead.id, version: lead.version };
  const rows: ButtonSpec[][] = recipient.accounts
    .slice(0, ACCOUNT_CHOICES_MAX)
    .map((account) => [{ label: `Approve · ${handleOf(account)}`, action: { ...base, action: 'approve', accountId: account.id } }]);
  rows.push([{ label: 'Back', action: { ...base, action: 'back' } }]);
  return { ...card, rows, webLink: false };
}

/** What a card turns into once its member left or unlinked the chat: no buttons. */
export function planRevoked(lead: CardLead | null, webUrl: string): CardPlan {
  return { body: lead === null ? null : bodyOf(lead, webUrl, null), rows: [], webLink: false, revoked: true };
}
