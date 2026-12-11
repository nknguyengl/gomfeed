import { describe, expect, it } from 'vitest';
import {
  AuditQuery,
  CreateWorkspaceInput,
  DecideInput,
  DraftEditInput,
  ErrorBody,
  HubEvent,
  MarkRepliesSeen,
  Me,
  SystemMe,
  PublicConfig,
  SourceRun,
  SupportUrl,
  ReadLimits,
  ReplyQuery,
  UnseenReplies,
  UpdateSocialAccountInput,
  Timezone,
  WorkspaceSettingsPatch,
} from '../src/index.ts';

const ws = '0a0a0a0a-0000-4000-8000-00000000000a';
const user = '0b0b0b0b-0000-4000-8000-00000000000b';

describe('api schemas', () => {
  it('parses the error envelope and rejects unknown codes', () => {
    expect(ErrorBody.parse({ error: { code: 'BUSY', message: 'later' } }).error.code).toBe('BUSY');
    expect(ErrorBody.safeParse({ error: { code: 'NOPE', message: '' } }).success).toBe(false);
  });

  it('carries run warnings by code and still reads the warnings stored as plain text', () => {
    const run = {
      id: '0c0c0c0c-0000-4000-8000-00000000000c', startedAt: '2026-12-11T00:00:00.000Z', finishedAt: '2026-12-11T00:01:00.000Z',
      jobId: null, fetched: 0, new: 0, updated: 0, errorCode: null, errorMessage: null,
    };
    const warnings = [{ code: 'EMPTY_STREAK', n: 3 }, { code: 'SKIPPED_ITEMS', n: 2 }, 'an old warning'];
    expect(SourceRun.parse({ ...run, warnings }).warnings).toEqual(warnings);
    expect(SourceRun.safeParse({ ...run, warnings: [{ code: 'SOMETHING_ELSE' }] }).success).toBe(false);
    expect(SourceRun.safeParse({ ...run, warnings: [{ code: 'EMPTY_STREAK', n: -1 }] }).success).toBe(false);
    expect(SourceRun.safeParse({ ...run, warnings: [{ code: 'EMPTY_STREAK', text: 'x' }] }).success).toBe(false);
  });

  it('parses /api/public-config', () => {
    expect(PublicConfig.parse({ mail: true, supportUrl: null, socialProviders: ['google'] })).toEqual({
      mail: true,
      supportUrl: null,
      socialProviders: ['google'],
    });
    // A hub from before social sign-in sends no providers: no buttons.
    expect(PublicConfig.parse({ mail: false, supportUrl: null })).toEqual({ mail: false, supportUrl: null, socialProviders: [] });
    expect(PublicConfig.safeParse({ mail: false, supportUrl: null, socialProviders: ['apple'] }).success).toBe(false);
    expect(PublicConfig.safeParse({ signup: 'invite', mail: false, supportUrl: null }).success).toBe(false);
    expect(PublicConfig.safeParse({ supportUrl: null }).success).toBe(false);
    expect(PublicConfig.safeParse({ mail: false }).success).toBe(false);
    expect(PublicConfig.safeParse({ mail: 'yes', supportUrl: null }).success).toBe(false);
    expect(PublicConfig.safeParse({ mail: false, supportUrl: null, extra: 1 }).success).toBe(false);
    expect(ErrorBody.safeParse({ error: { code: 'INVITE_CODE_INVALID', message: 'x' } }).success).toBe(false);
  });

  it.each(['https://support.example.com/gomfeed', 'https://example.com/support?ref=app', 'mailto:help@example.com', 'mailto:help@example.com?subject=Help'])(
    'takes %s as a support link',
    (value) => {
      expect(PublicConfig.parse({ mail: false, supportUrl: value }).supportUrl).toBe(value);
    },
  );

  it.each([
    'http://example.com/support',
    'javascript:alert(1)',
    'data:text/html,hi',
    'https://user:pass@example.com/x',
    'mailto:',
    'mailto:not-an-address',
    'mailto:a@b.com,c@d.com',
    'example.com/support',
    `https://example.com/${'x'.repeat(500)}`,
  ])('refuses %s as a support link', (value) => {
    expect(SupportUrl.safeParse(value).success).toBe(false);
  });

  it('parses /api/me', () => {
    const me = Me.parse({
      user: { id: user, email: 'a@example.test', name: 'A' },
      workspaces: [{ id: ws, name: 'W', slug: 'w-1', role: 'admin', permissions: ['member:create'] }],
      defaultWorkspaceId: ws,
      workspaceLlm: false,
      siteReading: true,
    });
    expect(me.workspaces[0]?.role).toBe('admin');
    expect(Me.safeParse({ ...me, workspaces: [{ ...me.workspaces[0], role: 'root' }] }).success).toBe(false);
    expect(Me.parse({ ...me, systemAdmin: true }).systemAdmin).toBe(true);
    expect(Me.safeParse({ ...me, systemAdmin: false }).success).toBe(false);
  });

  it('parses /api/system/me', () => {
    expect(SystemMe.parse({ user: { id: user, email: 'a@example.test', name: 'A' } }).user.id).toBe(user);
    expect(SystemMe.safeParse({ user: { id: user, email: 'a@example.test', name: 'A' }, role: 'x' }).success).toBe(false);
  });

  it('validates time zones and workspace names', () => {
    expect(Timezone.safeParse('Europe/Berlin').success).toBe(true);
    for (const bad of ['+07:00', 'Mars/Base', '', 'x'.repeat(65)]) expect(Timezone.safeParse(bad).success).toBe(false);
    expect(CreateWorkspaceInput.safeParse({ name: '  ', timezone: 'UTC' }).success).toBe(false);
  });

  it('requires at least one field in a settings patch', () => {
    expect(WorkspaceSettingsPatch.safeParse({}).success).toBe(false);
    expect(WorkspaceSettingsPatch.parse({ timezone: 'UTC' })).toEqual({ timezone: 'UTC' });
    expect(WorkspaceSettingsPatch.safeParse({ timezone: 'UTC', extra: 1 }).success).toBe(false);
  });

  it('coerces and bounds the audit query', () => {
    expect(AuditQuery.parse({ perPage: '20' }).perPage).toBe(20);
    expect(AuditQuery.parse({})).toEqual({ page: 1, perPage: 50, sort: { field: 'at', dir: 'desc' } });
    expect(AuditQuery.safeParse({ perPage: '500' }).success).toBe(false);
    expect(AuditQuery.safeParse({ action: 'DROP TABLE' }).success).toBe(false);
    expect(AuditQuery.parse({ action: 'member.removed,source.created' }).action).toEqual(['member.removed', 'source.created']);
    expect(AuditQuery.safeParse({ from: 'yesterday' }).success).toBe(false);
    expect(AuditQuery.safeParse({ limit: '20' }).success).toBe(false);
  });

  it('discriminates hub events and keeps them id-only', () => {
    expect(HubEvent.parse({ type: 'resync', workspaceId: ws }).type).toBe('resync');
    expect(HubEvent.safeParse({ type: 'member.removed', workspaceId: ws, memberId: user, userId: user }).success).toBe(true);
    expect(HubEvent.safeParse({ type: 'member.removed', workspaceId: ws, memberId: user, userId: user, email: 'x' }).success).toBe(false);
    expect(HubEvent.safeParse({ type: 'unknown', workspaceId: ws }).success).toBe(false);
  });

  it('carries agent events in the hub event union', () => {
    const agent = '0d0d0d0d-0000-4000-8000-00000000000d';
    const job = '0c0c0c0c-0000-4000-8000-00000000000c';
    expect(HubEvent.parse({ type: 'agent.status', workspaceId: ws, agentId: agent, status: 'online' }).type).toBe('agent.status');
    expect(HubEvent.parse({ type: 'agent.job', workspaceId: ws, agentId: agent, jobId: job }).type).toBe('agent.job');
  });

  it('bounds account read limits and accepts them as the only change of an account', () => {
    expect(ReadLimits.parse({ dailyRunCap: 30, activeHours: [22, 6] })).toEqual({ dailyRunCap: 30, activeHours: [22, 6] });
    expect(ReadLimits.safeParse({ dailyRunCap: 30, activeHours: null }).success).toBe(true);
    for (const bad of [
      { dailyRunCap: 0, activeHours: null },
      { dailyRunCap: 501, activeHours: null },
      { dailyRunCap: 30, activeHours: [8, 8] },
      { dailyRunCap: 30, activeHours: [8, 24] },
      { dailyRunCap: 30 },
    ]) {
      expect(ReadLimits.safeParse(bad).success).toBe(false);
    }
    expect(UpdateSocialAccountInput.safeParse({}).success).toBe(false);
    expect(UpdateSocialAccountInput.safeParse({ readLimits: { dailyRunCap: 10, activeHours: [8, 22] } }).success).toBe(true);
  });

  it('refuses NUL characters in draft text and skip reasons', () => {
    expect(DraftEditInput.safeParse({ version: 1, text: ' Chào bạn ' })).toMatchObject({ success: true, data: { text: 'Chào bạn' } });
    expect(DraftEditInput.safeParse({ version: 1, text: 'a\u0000b' }).success).toBe(false);
    const accountId = '0c0c0c0c-0000-4000-8000-00000000000c';
    expect(DecideInput.safeParse({ action: 'approve', version: 1, accountId, text: 'a\u0000b' }).success).toBe(false);
    expect(DecideInput.safeParse({ action: 'skip', version: 1, reason: 'a\u0000b' }).success).toBe(false);
    expect(DecideInput.safeParse({ action: 'skip', version: 1, reason: 'Không phù hợp' }).success).toBe(true);
    expect(DecideInput.parse({ action: 'skip', version: 1, kind: 'not_a_lead' })).toMatchObject({ kind: 'not_a_lead' });
    expect(DecideInput.parse({ action: 'skip', version: 1 })).not.toHaveProperty('kind');
    expect(DecideInput.safeParse({ action: 'skip', version: 1, kind: 'spam' }).success).toBe(false);
  });

  it('marks a lead posted by hand with an optional final text and no account', () => {
    expect(DecideInput.safeParse({ action: 'posted_manually', version: 2 })).toMatchObject({ success: true, data: { action: 'posted_manually', version: 2 } });
    expect(DecideInput.safeParse({ action: 'posted_manually', version: 2, text: ' Chào bạn ' })).toMatchObject({ success: true, data: { text: 'Chào bạn' } });
    for (const bad of [
      { action: 'posted_manually' },
      { action: 'posted_manually', version: 0 },
      { action: 'posted_manually', version: 2, text: '   ' },
      { action: 'posted_manually', version: 2, text: 'a\u0000b' },
      { action: 'posted_manually', version: 2, text: 'x'.repeat(5001) },
      { action: 'posted_manually', version: 2, accountId: '0c0c0c0c-0000-4000-8000-00000000000c' },
    ]) {
      expect(DecideInput.safeParse(bad).success).toBe(false);
    }
  });

  it('carries new replies in the hub event union with ids only', () => {
    const reply = '0c0c0c0c-0000-4000-8000-00000000000c';
    const lead = '0d0d0d0d-0000-4000-8000-00000000000d';
    expect(HubEvent.parse({ type: 'reply.new', workspaceId: ws, replyId: reply, leadId: lead }).type).toBe('reply.new');
    expect(HubEvent.safeParse({ type: 'reply.new', workspaceId: ws, replyId: reply, leadId: lead, text: 'hi' }).success).toBe(false);
    expect(HubEvent.safeParse({ type: 'reply.new', workspaceId: ws, replyId: 'x', leadId: lead }).success).toBe(false);
  });

  it('parses the reply list query from a query string', () => {
    expect(ReplyQuery.parse({})).toEqual({ limit: 50 });
    expect(ReplyQuery.parse({ unseen: 'true', limit: '20' })).toEqual({ unseen: true, limit: 20 });
    expect(ReplyQuery.parse({ unseen: 'false' }).unseen).toBe(false);
    expect(ReplyQuery.safeParse({ unseen: 'yes' }).success).toBe(false);
    expect(ReplyQuery.safeParse({ limit: '101' }).success).toBe(false);
    expect(ReplyQuery.safeParse({ cursor: 'a'.repeat(201) }).success).toBe(false);
    expect(ReplyQuery.safeParse({ extra: '1' }).success).toBe(false);
  });

  it('marks replies seen by ids or up to a time, never both or neither', () => {
    const id = '0c0c0c0c-0000-4000-8000-00000000000c';
    expect(MarkRepliesSeen.safeParse({ ids: [id] }).success).toBe(true);
    expect(MarkRepliesSeen.safeParse({ upTo: '2026-11-26T10:00:00.000Z' }).success).toBe(true);
    expect(MarkRepliesSeen.safeParse({ ids: [] }).success).toBe(false);
    expect(MarkRepliesSeen.safeParse({ ids: Array(101).fill(id) }).success).toBe(false);
    expect(MarkRepliesSeen.safeParse({ ids: [id], upTo: '2026-11-26T10:00:00.000Z' }).success).toBe(false);
    expect(MarkRepliesSeen.safeParse({}).success).toBe(false);
    expect(UnseenReplies.safeParse({ count: 100 }).success).toBe(true);
    expect(UnseenReplies.safeParse({ count: 101 }).success).toBe(false);
  });
});
