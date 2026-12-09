import { describe, expect, it } from 'vitest';
import {
  WhoamiResponse,
  AgentHello,
  CliExchangeRequest,
  CliExchangeResponse,
  EnrollRequest,
  JOB_KINDS,
  Job,
  JobResult,
  PollResponse,
  PresignRequest,
  ReadFeedInput,
  ReadRepliesOutput,
  isWriteKind,
} from '../src/agent.ts';

const job = '0c0c0c0c-0000-4000-8000-00000000000c';
const agent = '0d0d0d0d-0000-4000-8000-00000000000d';
const ws = '0a0a0a0a-0000-4000-8000-00000000000a';
const lease = '0e0e0e0e-0000-4000-8000-00000000000e';

const readJob = {
  id: job,
  attempt: 1,
  leaseToken: lease,
  leaseUntil: '2026-11-25T10:00:00.000Z',
  profile: 'Work 1',
  traceId: null,
  kind: 'read.feed',
  input: { feed: { source: 'facebook.group', group: '123456' }, limit: 20 },
};

describe('agent protocol', () => {
  it('trades a 43-character code and an RFC 7636 verifier, and answers an enrollment token', () => {
    const code = 'c'.repeat(43);
    expect(CliExchangeRequest.safeParse({ code, verifier: 'v'.repeat(43) }).success).toBe(true);
    expect(CliExchangeRequest.safeParse({ code, verifier: 'v'.repeat(129) }).success).toBe(false);
    expect(CliExchangeRequest.safeParse({ code, verifier: 'v'.repeat(42) }).success).toBe(false);
    expect(CliExchangeRequest.safeParse({ code: `${'c'.repeat(42)}=`, verifier: 'v'.repeat(43) }).success).toBe(false);
    expect(CliExchangeRequest.safeParse({ code, verifier: 'v'.repeat(43), extra: 1 }).success).toBe(false);
    expect(CliExchangeResponse.safeParse({ token: `enr_${'a'.repeat(43)}`, expiresAt: '2030-01-01T00:00:00.000Z' }).success).toBe(true);
    expect(CliExchangeResponse.safeParse({ token: 'dev_x', expiresAt: '2030-01-01T00:00:00.000Z' }).success).toBe(false);
  });

  it('parses an enrollment and refuses malformed tokens and profile names', () => {
    const ok = { token: `enr_${'a'.repeat(43)}`, hostname: 'mac', os: 'darwin', version: '0.3.0', profiles: ['Work 1'] };
    expect(EnrollRequest.parse(ok).profiles).toEqual(['Work 1']);
    expect(EnrollRequest.safeParse({ ...ok, token: 'abc' }).success).toBe(false);
    for (const bad of ['../x', '', ' lead', 'a'.repeat(65)]) {
      expect(EnrollRequest.safeParse({ ...ok, profiles: [bad] }).success).toBe(false);
    }
    expect(EnrollRequest.safeParse({ ...ok, extra: 1 }).success).toBe(false);
  });

  it('caps the long-poll wait and coerces it from a query string', () => {
    expect(AgentHello.parse({ version: '1.0.0' }).waitMs).toBe(25_000);
    expect(AgentHello.parse({ version: '1.0.0', waitMs: '500' }).waitMs).toBe(500);
    expect(AgentHello.safeParse({ version: '1.0.0', waitMs: 25_001 }).success).toBe(false);
    expect(AgentHello.safeParse({ version: '1.0.0', waitMs: 0 }).success).toBe(false);
  });

  it('parses jobs by kind and refuses unknown kinds or extra input fields', () => {
    expect(Job.parse(readJob).kind).toBe('read.feed');
    expect(Job.safeParse({ ...readJob, kind: 'shell.exec' }).success).toBe(false);
    expect(Job.safeParse({ ...readJob, input: { ...readJob.input, flags: '--eval' } }).success).toBe(false);
    expect(ReadFeedInput.safeParse({ feed: { source: 'facebook.group', group: '../etc' }, limit: 5 }).success).toBe(false);
    expect(PollResponse.parse({ job: null, minVersion: '0.3.0', rotate: false }).job).toBeNull();
  });

  it('parses a whoami answer strictly', () => {
    const ok = { agentId: crypto.randomUUID(), workspaceId: crypto.randomUUID(), minVersion: '0.1.0' };
    expect(WhoamiResponse.parse(ok)).toEqual(ok);
    expect(() => WhoamiResponse.parse({ ...ok, extra: 1 })).toThrow();
    expect(() => WhoamiResponse.parse({ ...ok, minVersion: 'latest' })).toThrow();
  });

  it('marks only comments as writes', () => {
    expect(Object.keys(JOB_KINDS).filter((k) => isWriteKind(k as keyof typeof JOB_KINDS))).toEqual(['write.comment']);
  });

  it('accepts only https URLs in a comment job', () => {
    const write = {
      ...readJob,
      kind: 'write.comment',
      input: { platform: 'facebook', url: 'https://www.facebook.com/groups/1/posts/2', text: 'hi', idempotencyKey: lease, account: 'me.page' },
    };
    expect(Job.safeParse(write).success).toBe(true);
    expect(Job.safeParse({ ...write, input: { ...write.input, url: 'http://www.facebook.com/x' } }).success).toBe(false);
    expect(Job.safeParse({ ...write, input: { ...write.input, url: 'javascript:alert(1)' } }).success).toBe(false);
  });

  it('parses results with defaults and needs an error for failures', () => {
    const done = JobResult.parse({ leaseToken: lease, status: 'succeeded', output: { rows: [], warnings: [] } });
    expect(done.artifacts).toEqual([]);
    expect(done.observedUrl).toBeNull();
    expect(JobResult.safeParse({ leaseToken: lease, status: 'failed' }).success).toBe(false);
    expect(
      JobResult.parse({ leaseToken: lease, status: 'unknown', error: { code: 'WRITE_UNKNOWN', message: 'timeout', retryable: false } }).status,
    ).toBe('unknown');
  });

  it('limits artifact uploads by type and size', () => {
    const ok = { jobId: job, leaseToken: lease, contentType: 'image/png', size: 1000 };
    expect(PresignRequest.safeParse(ok).success).toBe(true);
    expect(PresignRequest.safeParse({ ...ok, contentType: 'text/html' }).success).toBe(false);
    expect(PresignRequest.safeParse({ ...ok, size: 5 * 1024 * 1024 + 1 }).success).toBe(false);
  });

  it('parses reply reads and refuses other platforms or extra fields', () => {
    const replies = {
      ...readJob,
      kind: 'read.replies',
      input: {
        platform: 'facebook',
        url: 'https://www.facebook.com/groups/1/posts/2',
        commentUrl: 'https://www.facebook.com/groups/1/posts/2?comment_id=3',
        text: 'Mình làm được',
        account: 'me.page',
      },
    };
    expect(Job.parse(replies).kind).toBe('read.replies');
    expect(Job.safeParse({ ...replies, input: { ...replies.input, platform: 'x' } }).success).toBe(false);
    expect(Job.safeParse({ ...replies, input: { ...replies.input, commentUrl: undefined } }).success).toBe(false);
    expect(Job.safeParse({ ...replies, input: { ...replies.input, text: 'a'.repeat(5001) } }).success).toBe(false);
    expect(Job.safeParse({ ...replies, input: { ...replies.input, extra: 1 } }).success).toBe(false);
    expect(isWriteKind('read.replies')).toBe(false);
  });

  it('trusts a missing comment only after a complete read and caps replies at 100', () => {
    const reply = {
      nativeId: '42',
      author: 'Lan',
      authorUrl: 'https://www.facebook.com/lan',
      text: 'Inbox mình nhé',
      url: 'https://www.facebook.com/groups/1/posts/2?comment_id=3&reply_comment_id=42',
      publishedAt: null,
    };
    expect(ReadRepliesOutput.parse({ state: 'ok', complete: true, replies: [reply] }).replies).toHaveLength(1);
    expect(ReadRepliesOutput.safeParse({ state: 'ok', complete: false, replies: [] }).success).toBe(true);
    expect(ReadRepliesOutput.safeParse({ state: 'comment_missing', complete: true, replies: [] }).success).toBe(true);
    expect(ReadRepliesOutput.safeParse({ state: 'comment_missing', complete: false, replies: [] }).success).toBe(false);
    expect(ReadRepliesOutput.safeParse({ state: 'post_missing', complete: false, replies: [] }).success).toBe(true);
    expect(ReadRepliesOutput.safeParse({ state: 'ok', complete: true, replies: Array(101).fill(reply) }).success).toBe(false);
    expect(ReadRepliesOutput.safeParse({ state: 'ok', complete: true, replies: [{ ...reply, author: '' }] }).success).toBe(false);
    expect(ReadRepliesOutput.safeParse({ state: 'ok', complete: true, replies: [{ ...reply, url: 'http://x.test/' }] }).success).toBe(false);
  });

  it('refuses reply text Postgres cannot store: NUL or a lone surrogate', () => {
    const reply = { nativeId: '42', author: 'Lan', authorUrl: null, text: 'Inbox 😀', url: null, publishedAt: null };
    const ok = (fields: Record<string, unknown>) => ReadRepliesOutput.safeParse({ state: 'ok', complete: true, replies: [{ ...reply, ...fields }] }).success;
    expect(ok({})).toBe(true);
    // An emoji cut in half by `slice` leaves its high surrogate alone.
    const halfEmoji = 'Inbox 😀'.slice(0, -1);
    for (const field of ['author', 'text', 'nativeId']) {
      expect(ok({ [field]: 'a\u0000b' }), `${field} with NUL`).toBe(false);
      expect(ok({ [field]: halfEmoji }), `${field} with a lone high surrogate`).toBe(false);
      expect(ok({ [field]: '\uDE00x' }), `${field} with a lone low surrogate`).toBe(false);
    }
  });

  it('accepts a hello with or without the kinds the agent runs', () => {
    expect(AgentHello.parse({ version: '1.0.0' }).kinds).toBeUndefined();
    expect(AgentHello.parse({ version: '1.0.0', kinds: ['read.feed', 'read.replies'] }).kinds).toEqual(['read.feed', 'read.replies']);
    expect(AgentHello.safeParse({ version: '1.0.0', kinds: ['shell.exec'] }).success).toBe(false);
    expect(AgentHello.safeParse({ version: '1.0.0', kinds: Array(21).fill('read.feed') }).success).toBe(false);
  });

  it('accepts an optional report of a version the launcher rolled back', () => {
    const updateFailure = { version: '1.3.0', reason: 'crashed 3 times at startup (last exit 1)', at: '2026-11-27T01:02:03Z' };
    expect(AgentHello.parse({ version: '1.0.0' }).updateFailure).toBeUndefined();
    expect(AgentHello.parse({ version: '1.0.0', updateFailure }).updateFailure).toEqual(updateFailure);
    const bad = (patch: Record<string, unknown>) =>
      AgentHello.safeParse({ version: '1.0.0', updateFailure: { ...updateFailure, ...patch } }).success;
    expect(bad({ version: 'latest' })).toBe(false);
    expect(bad({ reason: '' })).toBe(false);
    expect(bad({ reason: 'x'.repeat(201) })).toBe(false);
    expect(bad({ reason: 'x'.repeat(200) })).toBe(true);
    expect(bad({ at: 'yesterday' })).toBe(false);
    expect(bad({ extra: 1 })).toBe(false);
  });
});
