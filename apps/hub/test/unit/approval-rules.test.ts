import type { LeadStatus } from '@gomfeed/contracts';
import { describe, expect, it } from 'vitest';
import { planAutoApproval, planDecision, planDraftEdit, type ApprovalLead, type Approver } from '../../src/modules/approval/domain/decide-rules.ts';
import { canTransition } from '../../src/modules/leads/domain/lead-state.ts';

const ME: Approver = { memberId: 'member-me', mayTakeOver: false };
const ADMIN: Approver = { memberId: 'member-admin', mayTakeOver: true };
const OTHER = 'member-other';

const lead = (changes: Partial<ApprovalLead> = {}): ApprovalLead => ({
  status: 'drafted',
  version: 3,
  assignee: null,
  draftText: 'Chào bạn',
  draftNeedsReview: false,
  channel: 'facebook',
  ...changes,
});

const approve = (changes: { version?: number; accountPlatform?: 'facebook' | 'threads'; text?: string } = {}) =>
  ({ action: 'approve', version: 3, accountPlatform: 'facebook', ...changes }) as const;

describe('lead transitions of a decision', () => {
  it('approves a drafted lead and skips anything not yet approved', () => {
    expect(canTransition('drafted', 'approved')).toBe(true);
    expect(canTransition('pending_approval', 'approved')).toBe(true);
    for (const from of ['detected', 'drafted', 'pending_approval'] as LeadStatus[]) expect(canTransition(from, 'skipped')).toBe(true);
    expect(canTransition('detected', 'approved')).toBe(false);
    expect(canTransition('approved', 'skipped')).toBe(false);
    // Only the hub takes an approval back, when the approved account is deleted.
    expect(canTransition('approved', 'drafted')).toBe(true);
  });
});

describe('draft edits', () => {
  it('claims a pool lead and keeps the status of a drafted one', () => {
    expect(planDraftEdit(lead(), ME, 3, 'Bản mới')).toEqual({ kind: 'apply', status: 'drafted', claim: true, event: 'draft_edited' });
    expect(planDraftEdit(lead({ assignee: ME.memberId, status: 'pending_approval' }), ME, 3, 'Bản mới')).toEqual({
      kind: 'apply',
      status: 'pending_approval',
      claim: false,
      event: 'draft_edited',
    });
  });

  it('turns a detected lead without a draft into a drafted one', () => {
    expect(planDraftEdit(lead({ status: 'detected', draftText: null }), ME, 3, 'Bản mới')).toEqual({ kind: 'apply', status: 'drafted', claim: true, event: 'drafted' });
  });

  it('refuses a stale version, a lead someone else holds, and a lead past approval', () => {
    expect(planDraftEdit(lead(), ME, 2, 'Bản mới')).toMatchObject({ kind: 'conflict' });
    expect(planDraftEdit(lead({ assignee: OTHER }), ME, 3, 'Bản mới')).toMatchObject({ kind: 'conflict', message: 'Someone else holds this lead' });
    expect(planDraftEdit(lead({ status: 'approved', assignee: ME.memberId }), ME, 3, 'Bản mới')).toMatchObject({ kind: 'bad_input' });
  });

  it('saving the current draft as it is is no edit', () => {
    expect(planDraftEdit(lead({ assignee: ME.memberId }), ME, 3, 'Chào bạn')).toEqual({ kind: 'apply', status: 'drafted', claim: false, event: null });
    expect(planDraftEdit(lead(), ME, 3, 'Chào bạn')).toEqual({ kind: 'apply', status: 'drafted', claim: true, event: null });
  });

  it('a person saving an assistant’s text as it is has looked at it; an assistant has not', () => {
    const flagged = lead({ assignee: ME.memberId, draftNeedsReview: true });
    expect(planDraftEdit(flagged, ME, 3, 'Chào bạn')).toEqual({ kind: 'apply', status: 'drafted', claim: false, event: 'draft_edited' });
    expect(planDraftEdit(flagged, { ...ME, assistant: true }, 3, 'Chào bạn')).toEqual({ kind: 'apply', status: 'drafted', claim: false, event: null });
  });

  it('lets a member who configures leads edit a lead someone else holds without taking it', () => {
    expect(planDraftEdit(lead({ assignee: OTHER }), ADMIN, 3, 'Bản mới')).toEqual({ kind: 'apply', status: 'drafted', claim: false, event: 'draft_edited' });
  });
});

describe('decisions', () => {
  it('approves a drafted or pending lead, claiming it from the pool', () => {
    expect(planDecision(lead(), ME, approve())).toEqual({ kind: 'apply', status: 'approved', claim: true, textChanged: false });
    expect(planDecision(lead({ status: 'pending_approval', assignee: ME.memberId }), ME, approve({ text: 'Mới' }))).toEqual({
      kind: 'apply',
      status: 'approved',
      claim: false,
      textChanged: true,
    });
  });

  it('approving with the current draft text is no edit', () => {
    expect(planDecision(lead(), ME, approve({ text: 'Chào bạn' }))).toMatchObject({ kind: 'apply', textChanged: false });
  });

  it('refuses to approve a detected lead, a lead without text, or an account of another platform', () => {
    expect(planDecision(lead({ status: 'detected', draftText: null }), ME, approve())).toMatchObject({ kind: 'bad_input' });
    expect(planDecision(lead({ draftText: null }), ME, approve())).toMatchObject({ kind: 'bad_input', message: 'The lead has no comment to post' });
    expect(planDecision(lead({ draftText: '  ' }), ME, approve())).toMatchObject({ kind: 'bad_input' });
    expect(planDecision(lead(), ME, approve({ accountPlatform: 'threads' }))).toMatchObject({ kind: 'bad_input' });
    // No account logs in to bluesky, so a bluesky post can never be approved.
    expect(planDecision(lead({ channel: 'bluesky' }), ME, approve())).toMatchObject({ kind: 'bad_input' });
  });

  it('never approves or auto-posts a TikTok lead, and lets it be marked posted by hand', () => {
    const hand = { kind: 'bad_input', message: expect.stringContaining('answered by hand') };
    expect(planDecision(lead({ channel: 'tiktok' }), ME, approve())).toMatchObject(hand);
    expect(planAutoApproval(lead({ channel: 'tiktok' }), 'tiktok')).toMatchObject(hand);
    expect(planDecision(lead({ channel: 'tiktok' }), ME, { action: 'posted_manually', version: 3 })).toMatchObject({ kind: 'apply', status: 'posted' });
  });

  it('refuses a line break on Facebook and Threads, where Enter sends the comment', () => {
    const paragraph = { kind: 'bad_input', message: expect.stringContaining('single paragraph') };
    expect(planDecision(lead({ draftText: 'Chào\nbạn' }), ME, approve())).toMatchObject(paragraph);
    expect(planDecision(lead(), ME, approve({ text: 'Chào\rbạn' }))).toMatchObject(paragraph);
    expect(planDecision(lead({ channel: 'threads' }), ME, approve({ accountPlatform: 'threads', text: 'Chào\nbạn' }))).toMatchObject(paragraph);
    // The text sent with the approval replaces the draft.
    expect(planDecision(lead({ draftText: 'Chào\nbạn' }), ME, approve({ text: 'Chào bạn' }))).toMatchObject({ kind: 'apply' });
    expect(planAutoApproval(lead({ draftText: 'Chào\nbạn' }), 'facebook')).toMatchObject(paragraph);
    expect(planAutoApproval(lead({ channel: 'reddit', draftText: 'Chào\nbạn' }), 'reddit')).toEqual({ kind: 'apply', text: 'Chào\nbạn' });
  });

  it('skips a detected lead without a draft', () => {
    expect(planDecision(lead({ status: 'detected', draftText: null }), ME, { action: 'skip', version: 3 })).toEqual({
      kind: 'apply',
      status: 'skipped',
      claim: true,
      textChanged: false,
    });
  });

  it('refuses to skip a lead that was approved or skipped already', () => {
    for (const status of ['approved', 'skipped', 'stale'] as LeadStatus[]) {
      expect(planDecision(lead({ status, assignee: ME.memberId }), ME, { action: 'skip', version: 3 })).toMatchObject({ kind: 'bad_input' });
    }
  });

  it('checks version and holder before the status: a decided lead is a conflict', () => {
    expect(planDecision(lead({ status: 'approved', version: 4, assignee: OTHER }), ME, approve())).toMatchObject({ kind: 'conflict' });
    expect(planDecision(lead({ assignee: OTHER }), ME, { action: 'skip', version: 3 })).toMatchObject({ kind: 'conflict' });
    expect(planDecision(lead({ assignee: OTHER }), ADMIN, { action: 'skip', version: 3 })).toMatchObject({ kind: 'apply', claim: false });
  });
});

describe('posted by hand', () => {
  const manual = (changes: { version?: number; text?: string } = {}) => ({ action: 'posted_manually', version: 3, ...changes }) as const;

  it('marks a drafted or pending lead posted, claiming it from the pool', () => {
    expect(planDecision(lead(), ME, manual())).toEqual({ kind: 'apply', status: 'posted', claim: true, textChanged: false });
    expect(planDecision(lead({ status: 'pending_approval', assignee: ME.memberId }), ME, manual({ text: 'Mới' }))).toEqual({
      kind: 'apply',
      status: 'posted',
      claim: false,
      textChanged: true,
    });
    expect(planDecision(lead(), ME, manual({ text: 'Chào bạn' }))).toMatchObject({ kind: 'apply', textChanged: false });
    // A person typed it: line breaks were their call, and any channel is theirs to post on.
    expect(planDecision(lead({ channel: 'bluesky', draftText: 'Chào\nbạn' }), ME, manual())).toMatchObject({ kind: 'apply' });
    for (const from of ['drafted', 'pending_approval'] as LeadStatus[]) expect(canTransition(from, 'posted')).toBe(true);
  });

  it('refuses with a conflict every status an agent may post or has posted, though the state rules allow posted from some', () => {
    for (const status of ['detected', 'approved', 'dispatched', 'posted', 'verified', 'skipped', 'failed', 'unknown', 'stale'] as LeadStatus[]) {
      expect(planDecision(lead({ status, assignee: ME.memberId }), ME, manual())).toMatchObject({ kind: 'conflict' });
    }
  });

  it('refuses a stale version and a lead someone else holds, as an approval does; an admin may act on it', () => {
    expect(planDecision(lead(), ME, manual({ version: 2 }))).toMatchObject({ kind: 'conflict' });
    expect(planDecision(lead({ assignee: OTHER }), ME, manual())).toMatchObject({ kind: 'conflict', message: 'Someone else holds this lead' });
    expect(planDecision(lead({ assignee: OTHER }), ADMIN, manual())).toMatchObject({ kind: 'apply', claim: false });
  });

  it('needs the text that was posted', () => {
    expect(planDecision(lead({ draftText: null }), ME, manual())).toMatchObject({ kind: 'bad_input' });
    expect(planDecision(lead({ draftText: ' ' }), ME, manual())).toMatchObject({ kind: 'bad_input' });
    expect(planDecision(lead({ draftText: null }), ME, manual({ text: 'Đã đăng' }))).toMatchObject({ kind: 'apply', textChanged: true });
  });
});

describe('auto-post and an assistant’s draft', () => {
  it('refuses a draft nobody has looked at, while a member may approve it', () => {
    expect(planAutoApproval(lead(), 'facebook')).toEqual({ kind: 'apply', text: 'Chào bạn' });
    expect(planAutoApproval(lead({ draftNeedsReview: true }), 'facebook')).toMatchObject({ kind: 'conflict' });
    expect(planDecision(lead({ draftNeedsReview: true }), ME, approve())).toMatchObject({ kind: 'apply', status: 'approved', textChanged: false });
  });
});
