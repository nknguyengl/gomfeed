import { randomUUID } from 'node:crypto';
import type { Lead, LeadDetail, LeadSettings, PostAccountList } from '@gomfeed/contracts';
import pg from 'pg';
import { LeadPipeline } from '../../src/modules/leads/index.ts';
import { ReplyTracker } from '../../src/modules/tracking/index.ts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createWorkspace, openEvents, signUp, startTestHub, type SignedUp, type SseReader, type TestHub } from './hub-client.ts';

let hub: TestHub;
/** Superuser: sets up rows the tests need (posts, leads, agents) without going through RLS. */
let su: pg.Pool;

type Member = SignedUp & { memberId: string };

interface Workspace {
  id: string;
  owner: Member;
}

async function memberIdOf(workspaceId: string, userId: string): Promise<string> {
  const { rows } = await su.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [workspaceId, userId]);
  return rows[0]!.id;
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  const id = await createWorkspace(owner.browser, label);
  return { id, owner: { ...owner, memberId: await memberIdOf(id, owner.userId) } };
}

async function addMember(ws: Workspace, label: string, role: 'operator' | 'viewer' | 'admin'): Promise<Member> {
  const member = await signUp(hub, label);
  const invited = await ws.owner.browser.post('/api/auth/organization/invite-member', { email: member.email, role, organizationId: ws.id });
  expect(invited.status).toBe(200);
  const { rows } = await su.query<{ id: string }>(`select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`, [
    ws.id,
    member.email,
  ]);
  expect((await member.browser.post('/api/auth/organization/accept-invitation', { invitationId: rows[0]!.id })).status).toBe(200);
  return { ...member, memberId: await memberIdOf(ws.id, member.userId) };
}

const call = (member: SignedUp, ws: Workspace, method: string, pathname: string, json?: unknown) =>
  member.browser.request(`/api/w/${ws.id}${pathname}`, { method, json });

interface LeadSeed {
  status?: string;
  draft?: string | null;
  assignee?: string | null;
  channel?: string;
  /** For an `approved` lead: the account it was approved with (approved by the workspace owner). */
  approvedWith?: { accountId: string; by: string };
}

/** A post and its lead, as the pipeline leaves them (default: a drafted facebook lead in the pool). */
async function seedLead(ws: Workspace, seed: LeadSeed = {}): Promise<{ id: string; version: number }> {
  const channel = seed.channel ?? 'facebook';
  const nativeId = randomUUID();
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, $2, $3, $4, 'Lan', 'Cần làm app') returning id`,
    [ws.id, channel, nativeId, `https://example.test/${nativeId}`],
  );
  const draft = seed.draft === undefined ? 'Chào bạn, bên mình làm được.' : seed.draft;
  const { rows } = await su.query<{ id: string; version: number }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at, assignee_member_id, claimed_at,
       approved_account_id, approved_by, approved_at)
     values ($1, $2, $3, 0.8, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id, version`,
    [
      ws.id,
      items[0]!.id,
      seed.status ?? 'drafted',
      draft,
      draft === null ? null : 'fake-model',
      draft === null ? null : 'draft@v1',
      draft === null ? null : new Date(),
      seed.assignee ?? null,
      seed.assignee ? new Date() : null,
      seed.approvedWith?.accountId ?? null,
      seed.approvedWith?.by ?? null,
      seed.approvedWith ? new Date() : null,
    ],
  );
  return rows[0]!;
}

/** An account logged in on an agent of the owner: an approval queues its comment there. */
async function createAccount(ws: Workspace, platform: string, handle: string): Promise<string> {
  const res = await call(ws.owner, ws, 'POST', '/accounts', { platform, handle });
  if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
  const id = ((await res.json()) as { id: string }).id;
  await assignToAgentOf(ws, id, ws.owner);
  return id;
}

async function grant(ws: Workspace, accountId: string, memberId: string): Promise<void> {
  expect((await call(ws.owner, ws, 'PUT', `/accounts/${accountId}/grants/${memberId}`)).status).toBe(204);
}

/** Logs the account in on a profile of an agent `member` enrolled, with posting turned on. */
async function assignToAgentOf(ws: Workspace, accountId: string, member: Member): Promise<void> {
  const { rows } = await su.query<{ id: string }>(
    `insert into agents (workspace_id, owner_user_id, hostname, os, version, secret_hash, writes) values ($1, $2, 'laptop', 'darwin', '1.0.0', 'x', true) returning id`,
    [ws.id, member.userId],
  );
  const agentId = rows[0]!.id;
  await su.query(`insert into agent_profiles (workspace_id, agent_id, name) values ($1, $2, 'Default')`, [ws.id, agentId]);
  await su.query(`update social_accounts set agent_id = $2, profile = 'Default' where id = $1`, [accountId, agentId]);
}

async function leadRow(id: string) {
  const { rows } = await su.query<{
    status: string;
    version: number;
    assignee_member_id: string | null;
    draft_text: string | null;
    approved_account_id: string | null;
    approved_by: string | null;
    approved_at: Date | null;
    claimed_at: Date | null;
    draft_edited_by: string | null;
  }>(
    'select status, version, assignee_member_id, draft_text, approved_account_id, approved_by, approved_at, claimed_at, draft_edited_by from leads where id = $1',
    [id],
  );
  return rows[0]!;
}

async function audits(ws: Workspace, like: string) {
  const { rows } = await su.query<{ action: string; actor_id: string | null; target: string | null; metadata: Record<string, unknown> }>(
    `select action, actor_id, target, metadata from audit_log where workspace_id = $1 and action like $2 order by at, id`,
    [ws.id, like],
  );
  return rows;
}

const eventKinds = async (member: SignedUp, ws: Workspace, leadId: string) =>
  (await member.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${leadId}`)).events.map((e) => [e.kind, e.actor]);

/** The next `lead.changed` event of the stream (other event types are skipped). */
async function nextLeadChanged(events: SseReader): Promise<string | undefined> {
  for (;;) {
    const event = await events.nextData<{ type: string; leadId?: string }>();
    if (event === null) return undefined;
    if (event.type === 'lead.changed') return event.leadId;
  }
}

beforeAll(async () => {
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  hub = await startTestHub();
});

afterAll(async () => {
  await hub?.close();
  await su?.end();
});

describe('decide', () => {
  it('two members approving at once: one wins, the other gets CONFLICT, and the streams hear it', async () => {
    const ws = await newWorkspace('approve-race');
    const operator = await addMember(ws, 'race-operator', 'operator');
    const ownerAccount = await createAccount(ws, 'facebook', 'shop-page');
    const shared = await createAccount(ws, 'facebook', 'shared-page');
    await grant(ws, shared, operator.memberId);
    const lead = await seedLead(ws);

    const events = await openEvents(ws.owner.browser, ws.id);
    expect(events.response.headers.get('x-accel-buffering')).toBe('no');
    try {
      const [mine, theirs] = await Promise.all([
        call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: ownerAccount }),
        call(operator, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: shared }),
      ]);
      expect([mine.status, theirs.status].sort()).toEqual([200, 409]);
      const loser = mine.status === 409 ? mine : theirs;
      expect(await loser.json()).toMatchObject({ error: { code: 'CONFLICT' } });
      const winner = (await (mine.status === 200 ? mine : theirs).json()) as Lead;
      const [by, accountId] = mine.status === 200 ? [ws.owner.memberId, ownerAccount] : [operator.memberId, shared];
      expect(winner).toMatchObject({ status: 'approved', assignee: by, approval: { accountId, by, at: expect.any(String) } });
      expect(await nextLeadChanged(events)).toBe(lead.id);
    } finally {
      await events.cancel();
    }
    expect((await audits(ws, 'lead.approved')).length).toBe(1);
  });

  it('a viewer is refused with 403 and the refusal is audited', async () => {
    const ws = await newWorkspace('viewer-decide');
    const viewer = await addMember(ws, 'decide-viewer', 'viewer');
    const lead = await seedLead(ws);

    const decided = await call(viewer, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version });
    expect(decided.status).toBe(403);
    expect(await decided.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    expect((await call(viewer, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version, text: 'Xin chào' })).status).toBe(403);
    expect((await call(viewer, ws, 'GET', '/post-accounts')).status).toBe(403);

    expect(await audits(ws, 'lead.%denied')).toEqual([
      {
        action: 'lead.decide_denied',
        actor_id: viewer.userId,
        target: lead.id,
        metadata: { reason: 'role', permission: 'draft:approve', role: 'viewer', memberId: viewer.memberId },
      },
      expect.objectContaining({ action: 'lead.draft_edit_denied', target: lead.id, metadata: expect.objectContaining({ permission: 'draft:edit' }) }),
    ]);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });

    // An id that is no uuid (here a NUL character) is still audited, without the id.
    expect((await call(viewer, ws, 'POST', '/leads/%00/decide', { action: 'skip', version: 1 })).status).toBe(403);
    expect((await audits(ws, 'lead.decide_denied')).at(-1)).toMatchObject({ actor_id: viewer.userId, target: null });
    expect((await call(ws.owner, ws, 'POST', '/leads/%00/decide', { action: 'skip', version: 1 })).status).toBe(400);
  });

  it('an operator may post with their own and granted accounts only; a shared account without a grant is 403 and audited', async () => {
    const ws = await newWorkspace('accounts');
    const operator = await addMember(ws, 'accounts-operator', 'operator');
    const own = await createAccount(ws, 'facebook', 'operator-own');
    await assignToAgentOf(ws, own, operator);
    const granted = await createAccount(ws, 'facebook', 'granted-page');
    await grant(ws, granted, operator.memberId);
    const ungranted = await createAccount(ws, 'facebook', 'ungranted-page');
    const threads = await createAccount(ws, 'threads', 'threads-page');

    const listed = await operator.browser.getJson<PostAccountList>(`/api/w/${ws.id}/post-accounts`);
    expect(listed.items.map((a) => [a.id, a.via])).toEqual([
      [granted, 'grant'],
      [own, 'own'],
    ]);
    const forOwner = await ws.owner.browser.getJson<PostAccountList>(`/api/w/${ws.id}/post-accounts`);
    expect(new Set(forOwner.items.map((a) => a.id))).toEqual(new Set([own, granted, ungranted, threads]));
    // The others are logged in on the owner's agent (see `createAccount`).
    expect(forOwner.items.filter((a) => a.via === 'admin').map((a) => a.id)).toEqual([own]);

    const refused = await seedLead(ws);
    const denied = await call(operator, ws, 'POST', `/leads/${refused.id}/decide`, { action: 'approve', version: refused.version, accountId: ungranted });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    // The refusal is kept although the request's transaction rolled back; the lead did not move.
    expect(await audits(ws, 'lead.decide_denied')).toEqual([
      expect.objectContaining({
        actor_id: operator.userId,
        target: refused.id,
        metadata: { reason: 'account', decision: 'approve', accountId: ungranted, memberId: operator.memberId },
      }),
    ]);
    expect(await leadRow(refused.id)).toMatchObject({ status: 'drafted', version: refused.version, assignee_member_id: null });

    // Distinct texts: the same comment twice in a week is refused as a duplicate.
    for (const [accountId, draft] of [
      [own, 'Chào bạn, bên mình làm được.'],
      [granted, 'Mình có thể giúp bạn dựng ứng dụng này, nhắn mình nhé!'],
    ] as const) {
      const lead = await seedLead(ws, { draft });
      const res = await call(operator, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId });
      expect(res.status).toBe(200);
      expect(await leadRow(lead.id)).toMatchObject({ status: 'approved', approved_account_id: accountId, approved_by: operator.memberId });
    }
    expect((await audits(ws, 'lead.approved')).map((a) => a.metadata['via'])).toEqual(['own', 'grant']);

    const otherPlatform = await seedLead(ws);
    const mismatch = await call(ws.owner, ws, 'POST', `/leads/${otherPlatform.id}/decide`, { action: 'approve', version: otherPlatform.version, accountId: threads });
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    const bluesky = await seedLead(ws, { channel: 'bluesky' });
    expect((await call(ws.owner, ws, 'POST', `/leads/${bluesky.id}/decide`, { action: 'approve', version: bluesky.version, accountId: own })).status).toBe(400);
  });

  it('a TikTok lead is answered by hand: no approval, no posting account, no budget, no auto-post', async () => {
    const ws = await newWorkspace('tiktok-hand');
    const tiktok = await createAccount(ws, 'tiktok', 'tt');
    const facebook = await createAccount(ws, 'facebook', 'fb');
    const listed = await ws.owner.browser.getJson<PostAccountList>(`/api/w/${ws.id}/post-accounts`);
    expect(listed.items.map((a) => a.id)).toEqual([facebook]);
    const budgets = await ws.owner.browser.getJson<{ items: { accountId: string }[] }>(`/api/w/${ws.id}/outreach/budgets`);
    expect(budgets.items.map((b) => b.accountId)).toEqual([facebook]);
    expect((await call(ws.owner, ws, 'PUT', `/outreach/budgets/${tiktok}`, { limits: null })).status).toBe(400);
    const autoPost = { activeHours: [0, 23], autoPost: { enabled: false, threshold: 0.9, accounts: [tiktok] } };
    expect((await call(ws.owner, ws, 'PUT', '/settings/outreach', autoPost)).status).toBe(400);

    const lead = await seedLead(ws, { channel: 'tiktok' });
    for (const accountId of [tiktok, facebook]) {
      const res = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId });
      expect(res.status).toBeGreaterThanOrEqual(400);
    }
    const refused = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: facebook });
    expect(await refused.json()).toMatchObject({ error: { code: 'BAD_INPUT', message: expect.stringContaining('answered by hand') } });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', approved_account_id: null });

    const posted = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'posted_manually', version: lead.version });
    expect(posted.status).toBe(200);
    expect(await posted.json()).toMatchObject({ status: 'posted', manualPost: { by: ws.owner.memberId } });
  });

  it('an admin approves with any account', async () => {
    const ws = await newWorkspace('admin-any');
    const admin = await addMember(ws, 'any-admin', 'admin');
    const account = await createAccount(ws, 'facebook', 'nobody-granted');
    const lead = await seedLead(ws);
    const res = await call(admin, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account, text: '  Chào bạn!  ' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'approved',
      draft: { text: 'Chào bạn!', model: 'fake-model', editedBy: admin.memberId },
      approval: { accountId: account, by: admin.memberId },
    });
    expect(await eventKinds(admin, ws, lead.id)).toEqual([
      ['claimed', admin.memberId],
      ['draft_edited', admin.memberId],
      ['approved', admin.memberId],
    ]);

  });

  it('deleting an account takes back the approvals made with it: the leads go back to drafted, and the streams hear it', async () => {
    const ws = await newWorkspace('account-deleted');
    const operator = await addMember(ws, 'deleted-operator', 'operator');
    const account = await createAccount(ws, 'facebook', 'to-delete');
    const kept = await createAccount(ws, 'facebook', 'kept');
    await grant(ws, account, operator.memberId);
    const lead = await seedLead(ws);
    const approved = await call(operator, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account });
    expect(approved.status).toBe(200);
    const { version } = (await approved.json()) as Lead;
    const other = await seedLead(ws, { status: 'approved', approvedWith: { accountId: kept, by: ws.owner.memberId } });
    await su.query(`update leads set claimed_at = now() - interval '3 hours' where id = $1`, [lead.id]);

    const events = await openEvents(ws.owner.browser, ws.id);
    try {
      expect((await call(ws.owner, ws, 'DELETE', `/accounts/${account}`)).status).toBe(204);
      expect(await nextLeadChanged(events)).toBe(lead.id);
    } finally {
      await events.cancel();
    }
    const row = await leadRow(lead.id);
    expect(row).toMatchObject({
      status: 'drafted',
      version: version + 1,
      assignee_member_id: operator.memberId,
      draft_text: 'Chào bạn, bên mình làm được.',
      approved_account_id: null,
      approved_by: null,
      approved_at: null,
    });
    // The holder gets their two hours again: the lead is theirs to approve with another account.
    expect(Date.now() - row.claimed_at!.getTime()).toBeLessThan(60_000);
    const detail = await operator.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${lead.id}`);
    expect(detail.lead.approval).toBeNull();
    expect(detail.events.at(-1)).toMatchObject({ kind: 'approval_revoked', fromStatus: 'approved', toStatus: 'drafted', actor: null });
    expect(await leadRow(other.id)).toMatchObject({ status: 'approved', approved_account_id: kept });

    // The database refuses an approved lead without its account, should anything bypass the hub.
    await expect(su.query(`delete from social_accounts where id = $1`, [kept])).rejects.toThrow(/leads_approved_account_check/);
  });

  it('an approval racing the deletion of its account is refused, not a server error', async () => {
    const ws = await newWorkspace('account-race');
    const account = await createAccount(ws, 'facebook', 'racing');
    const lead = await seedLead(ws);
    const deleter = await su.connect();
    try {
      // Stands in for a deletion that has locked the account and not committed yet.
      await deleter.query('begin');
      await deleter.query('select id from social_accounts where id = $1 for update', [account]);
      const approving = call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account });
      for (let waited = 0; ; waited += 50) {
        const { rows } = await su.query<{ n: number }>(
          `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and query ilike '%for key share%'`,
        );
        if (rows[0]!.n > 0) break;
        if (waited > 10_000) throw new Error('the approval never waited for the account lock');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await deleter.query('delete from social_accounts where id = $1', [account]);
      await deleter.query('commit');
      const res = await approving;
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });
    } finally {
      deleter.release();
    }
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
  });

  it('claims a pool lead, refuses a lead someone else holds, and lets an admin skip it', async () => {
    const ws = await newWorkspace('holding');
    const first = await addMember(ws, 'holding-first', 'operator');
    const second = await addMember(ws, 'holding-second', 'operator');
    const lead = await seedLead(ws);

    const skipped = await call(first, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version, kind: 'not_a_lead', reason: 'Không phù hợp' });
    expect(skipped.status).toBe(200);
    expect(await skipped.json()).toMatchObject({ status: 'skipped', skipKind: 'not_a_lead', assignee: first.memberId, approval: null });
    expect(await eventKinds(first, ws, lead.id)).toEqual([
      ['claimed', first.memberId],
      ['skipped', first.memberId],
    ]);
    expect((await audits(ws, 'lead.skipped'))[0]?.metadata).toMatchObject({ kind: 'not_a_lead', reason: 'Không phù hợp', claimed: true, fromStatus: 'drafted' });

    const held = await seedLead(ws, { assignee: first.memberId });
    const refused = await call(second, ws, 'POST', `/leads/${held.id}/decide`, { action: 'skip', version: held.version });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'CONFLICT', message: 'Someone else holds this lead' } });
    expect((await call(second, ws, 'PATCH', `/leads/${held.id}/draft`, { version: held.version, text: 'Của tôi' })).status).toBe(409);

    const byOwner = await call(ws.owner, ws, 'POST', `/leads/${held.id}/decide`, { action: 'skip', version: held.version });
    expect(byOwner.status).toBe(200);
    expect(await byOwner.json()).toMatchObject({ status: 'skipped', skipKind: null, assignee: first.memberId });
    expect((await audits(ws, 'lead.skipped')).map((a) => a.metadata.kind)).toContain(null);
  });

  it('skips a detected lead without a draft, and refuses to approve one', async () => {
    const ws = await newWorkspace('skip-detected');
    const account = await createAccount(ws, 'facebook', 'page');
    const lead = await seedLead(ws, { status: 'detected', draft: null });
    const approve = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account });
    expect(approve.status).toBe(400);
    const res = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version });
    expect(res.status).toBe(200);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'skipped', draft_text: null });
    const again = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version + 1 });
    expect(again.status).toBe(400);
  });

  it('refuses a stale version with CONFLICT', async () => {
    const ws = await newWorkspace('stale');
    const lead = await seedLead(ws);
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version, text: 'Bản mới' })).status).toBe(200);
    const res = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version, text: 'Cũ' })).status).toBe(409);
    expect((await leadRow(lead.id)).draft_text).toBe('Bản mới');
  });

  it('sends lead.changed only for a committed decision', async () => {
    const ws = await newWorkspace('notify');
    const refused = await seedLead(ws);
    const decided = await seedLead(ws);
    const events = await openEvents(ws.owner.browser, ws.id);
    try {
      expect((await call(ws.owner, ws, 'POST', `/leads/${refused.id}/decide`, { action: 'skip', version: refused.version + 5 })).status).toBe(409);
      expect((await call(ws.owner, ws, 'POST', `/leads/${decided.id}/decide`, { action: 'skip', version: decided.version })).status).toBe(200);
      expect(await nextLeadChanged(events)).toBe(decided.id);
    } finally {
      await events.cancel();
    }
  });
});

describe('posted by hand', () => {
  const manual = (member: SignedUp, ws: Workspace, lead: { id: string; version: number }, extra: Record<string, unknown> = {}) =>
    call(member, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'posted_manually', version: lead.version, ...extra });

  async function postedComments(leadId: string) {
    const { rows } = await su.query<{ job_id: string | null; manual: boolean; account_id: string | null; comment_url: string | null; text: string; author_key: string | null }>(
      'select job_id, manual, account_id, comment_url, text, author_key from posted_comments where lead_id = $1',
      [leadId],
    );
    return rows;
  }

  async function writeJobs(ws: Workspace) {
    const { rows } = await su.query<{ n: number }>(`select count(*)::int as n from agent_jobs where workspace_id = $1 and kind = 'write.comment'`, [ws.id]);
    return rows[0]!.n;
  }

  it('marks a drafted lead posted with the final text, records the comment for the anti-spam checks and queues nothing', async () => {
    const ws = await newWorkspace('manual-post');
    const operator = await addMember(ws, 'manual-operator', 'operator');
    const lead = await seedLead(ws);
    await su.query(`update leads set author_key = 'facebook:lan' where id = $1`, [lead.id]);

    const res = await manual(operator, ws, lead, { text: 'Chào bạn, mình vừa nhắn.' });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Lead;
    expect(body).toMatchObject({
      status: 'posted',
      assignee: operator.memberId,
      approval: null,
      post: null,
      manualPost: { by: operator.memberId, at: expect.any(String) },
      draft: { text: 'Chào bạn, mình vừa nhắn.' },
    });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'posted', draft_text: 'Chào bạn, mình vừa nhắn.', approved_account_id: null, draft_edited_by: operator.memberId });
    expect(await postedComments(lead.id)).toEqual([
      { job_id: null, manual: true, account_id: null, comment_url: null, text: 'Chào bạn, mình vừa nhắn.', author_key: 'facebook:lan' },
    ]);
    expect(await eventKinds(operator, ws, lead.id)).toEqual([
      ['claimed', operator.memberId],
      ['draft_edited', operator.memberId],
      ['posted_manually', operator.memberId],
    ]);
    expect(await audits(ws, 'lead.posted_manually')).toEqual([
      {
        action: 'lead.posted_manually',
        actor_id: operator.userId,
        target: lead.id,
        metadata: { fromStatus: 'drafted', edited: true, claimed: true, length: 'Chào bạn, mình vừa nhắn.'.length, memberId: operator.memberId },
      },
    ]);
    expect(await audits(ws, 'lead.skipped')).toEqual([]);
    // No job, no reservation: nothing of the account's write budget is used.
    expect(await writeJobs(ws)).toBe(0);
    const { rows: reservations } = await su.query('select id from budget_reservations where workspace_id = $1', [ws.id]);
    expect(reservations).toEqual([]);

    // Counted with the posted leads, and apart; the outreach and replies screens still load.
    expect(await ws.owner.browser.getJson(`/api/w/${ws.id}/leads/counts`)).toEqual({ total: 1, posted: 1, postedManually: 1 });
    expect((await call(ws.owner, ws, 'GET', '/outreach')).status).toBe(200);
    expect((await call(ws.owner, ws, 'GET', '/outreach/budgets')).status).toBe(200);
    expect((await call(ws.owner, ws, 'GET', '/replies')).status).toBe(200);
    expect((await call(ws.owner, ws, 'GET', '/replies/unseen-count')).status).toBe(200);

    // The comment has no URL and no account: no reply check is ever started for it.
    await hub.app.get(ReplyTracker).tick();
    const { rows: watches } = await su.query('select 1 from reply_watches where lead_id = $1', [lead.id]);
    expect(watches).toEqual([]);
  });

  it('a pending lead posted with its draft as it is: no edit', async () => {
    const ws = await newWorkspace('manual-pending');
    const lead = await seedLead(ws, { status: 'pending_approval', assignee: ws.owner.memberId });
    const res = await manual(ws.owner, ws, lead);
    expect(res.status).toBe(200);
    expect(await eventKinds(ws.owner, ws, lead.id)).toEqual([['posted_manually', ws.owner.memberId]]);
    expect((await audits(ws, 'lead.posted_manually'))[0]?.metadata).toMatchObject({ fromStatus: 'pending_approval', edited: false, claimed: false });
    expect((await postedComments(lead.id))[0]).toMatchObject({ manual: true, text: 'Chào bạn, bên mình làm được.' });
  });

  it('a later approval of the same post, author or text is refused as a duplicate', async () => {
    const ws = await newWorkspace('manual-duplicate');
    const account = await createAccount(ws, 'facebook', 'page');
    const byHand = await seedLead(ws);
    const sameAuthor = await seedLead(ws, { draft: 'Một câu khác hẳn, về giá cả.' });
    const similar = await seedLead(ws);
    await su.query(`update leads set author_key = 'facebook:lan' where id = any($1)`, [[byHand.id, sameAuthor.id]]);
    expect((await manual(ws.owner, ws, byHand)).status).toBe(200);

    for (const lead of [sameAuthor, similar]) {
      const res = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: 'DUPLICATE' } });
      expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
    }
    expect(await writeJobs(ws)).toBe(0);
  });

  it('refuses every status but drafted and pending_approval with CONFLICT, changing nothing', async () => {
    const ws = await newWorkspace('manual-statuses');
    const account = await createAccount(ws, 'facebook', 'page');
    for (const status of ['approved', 'dispatched', 'unknown', 'failed', 'skipped', 'stale', 'posted', 'verified', 'detected']) {
      const lead = await seedLead(ws, {
        status,
        assignee: ws.owner.memberId,
        ...(['approved', 'dispatched', 'unknown', 'failed', 'posted', 'verified'].includes(status) && { approvedWith: { accountId: account, by: ws.owner.memberId } }),
      });
      const res = await manual(ws.owner, ws, lead);
      expect(res.status, status).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: 'CONFLICT' } });
      expect(await leadRow(lead.id)).toMatchObject({ status, version: lead.version });
      expect(await postedComments(lead.id)).toEqual([]);
    }
    expect(await audits(ws, 'lead.posted_manually')).toEqual([]);
  });

  it('refuses while a write of the lead may still post, whatever its status says, and accepts once it ended', async () => {
    const ws = await newWorkspace('manual-live-job');
    const account = await createAccount(ws, 'facebook', 'page');
    const lead = await seedLead(ws);
    expect((await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version: lead.version, accountId: account })).status).toBe(200);
    const { rows: jobs } = await su.query<{ id: string }>(`select id from agent_jobs where workspace_id = $1 and kind = 'write.comment'`, [ws.id]);
    expect(jobs).toHaveLength(1);
    // The lead looks like a draft again while its job is still out there (or its outcome unknown).
    for (const state of ['queued', 'leased', 'started', 'unknown']) {
      await su.query(`update agent_jobs set state = $2 where id = $1`, [jobs[0]!.id, state]);
      const { rows } = await su.query<{ version: number }>(
        `update leads set status = 'drafted', approved_account_id = null, approved_by = null, approved_at = null where id = $1 returning version`,
        [lead.id],
      );
      const res = await manual(ws.owner, ws, { id: lead.id, version: rows[0]!.version });
      expect(res.status, state).toBe(409);
      expect(await res.json()).toMatchObject({ error: { code: 'CONFLICT', message: expect.stringContaining('agent') } });
      expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: rows[0]!.version });
      expect(await postedComments(lead.id)).toEqual([]);
    }

    await su.query(`update agent_jobs set state = 'cancelled' where id = $1`, [jobs[0]!.id]);
    await su.query(`update budget_reservations set state = 'released', released_at = now() where lead_id = $1`, [lead.id]);
    const current = await leadRow(lead.id);
    expect((await manual(ws.owner, ws, { id: lead.id, version: current.version })).status).toBe(200);
    expect(await audits(ws, 'lead.posted_manually')).toHaveLength(1);
  });

  it('refuses a stale version, a lead someone else holds, and a viewer, as an approval does', async () => {
    const ws = await newWorkspace('manual-holding');
    const first = await addMember(ws, 'manual-first', 'operator');
    const second = await addMember(ws, 'manual-second', 'operator');
    const viewer = await addMember(ws, 'manual-viewer', 'viewer');

    const stale = await seedLead(ws);
    const old = await manual(ws.owner, ws, { id: stale.id, version: stale.version + 1 });
    expect(old.status).toBe(409);
    expect(await old.json()).toMatchObject({ error: { code: 'CONFLICT' } });

    const held = await seedLead(ws, { assignee: first.memberId });
    const refused = await manual(second, ws, held);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ error: { code: 'CONFLICT', message: 'Someone else holds this lead' } });

    const denied = await manual(viewer, ws, held);
    expect(denied.status).toBe(403);
    expect((await audits(ws, 'lead.decide_denied')).at(-1)).toMatchObject({ actor_id: viewer.userId, target: held.id });

    // Bad input never reaches the lead.
    expect((await manual(first, ws, held, { text: '   ' })).status).toBe(400);
    expect((await manual(first, ws, held, { accountId: randomUUID() })).status).toBe(400);
    for (const lead of [stale, held]) expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });

    const byOwner = await manual(ws.owner, ws, held);
    expect(byOwner.status).toBe(200);
    expect(await byOwner.json()).toMatchObject({ status: 'posted', assignee: first.memberId, manualPost: { by: ws.owner.memberId } });
  });
});

describe('draft edits', () => {
  it('a member writes the first draft of a detected lead, which becomes drafted', async () => {
    const ws = await newWorkspace('member-draft');
    const operator = await addMember(ws, 'draft-operator', 'operator');
    const lead = await seedLead(ws, { status: 'detected', draft: null });
    const res = await call(operator, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version, text: 'Chào bạn \uD800 mình làm được' });
    expect(res.status).toBe(200);
    const saved = (await res.json()) as Lead;
    expect(saved).toMatchObject({
      status: 'drafted',
      version: lead.version + 1,
      assignee: operator.memberId,
      draft: { text: 'Chào bạn � mình làm được', model: null, promptVersion: null, editedBy: operator.memberId, editedAt: expect.any(String) },
    });
    expect(await eventKinds(operator, ws, lead.id)).toEqual([
      ['claimed', operator.memberId],
      ['drafted', operator.memberId],
    ]);
    expect((await audits(ws, 'lead.draft_edited')).map((a) => a.metadata)).toEqual([
      expect.objectContaining({ fromStatus: 'detected', toStatus: 'drafted', claimed: true, memberId: operator.memberId }),
    ]);

    // An edit of the held draft keeps the status and records draft_edited.
    const edited = await call(operator, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: saved.version, text: 'Bản thứ hai' });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ status: 'drafted', draft: { text: 'Bản thứ hai' } });
    expect((await eventKinds(operator, ws, lead.id)).at(-1)).toEqual(['draft_edited', operator.memberId]);
  });

  it('refuses an edit of an approved lead and bad input', async () => {
    const ws = await newWorkspace('draft-bad');
    const account = await createAccount(ws, 'facebook', 'page');
    const lead = await seedLead(ws, { status: 'approved', approvedWith: { accountId: account, by: ws.owner.memberId } });
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version, text: 'Muộn rồi' })).status).toBe(400);
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version, text: '   ' })).status).toBe(400);
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${randomUUID()}/draft`, { version: 1, text: 'Không có' })).status).toBe(404);

    // Postgres stores no NUL character: refused as bad input, never a server error.
    const drafted = await seedLead(ws);
    for (const [method, pathname, body] of [
      ['PATCH', 'draft', { version: drafted.version, text: 'a\u0000b' }],
      ['POST', 'decide', { action: 'approve', version: drafted.version, accountId: account, text: 'a\u0000b' }],
      ['POST', 'decide', { action: 'skip', version: drafted.version, reason: 'a\u0000b' }],
    ] as const) {
      const res = await call(ws.owner, ws, method, `/leads/${drafted.id}/${pathname}`, body);
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    }
    expect(await leadRow(drafted.id)).toMatchObject({ status: 'drafted', version: drafted.version });
  });

  it('saving or approving the current draft text is no edit', async () => {
    const ws = await newWorkspace('same-text');
    const account = await createAccount(ws, 'facebook', 'page');
    const current = 'Chào bạn, bên mình làm được.';
    const held = await seedLead(ws, { assignee: ws.owner.memberId });
    const saved = await call(ws.owner, ws, 'PATCH', `/leads/${held.id}/draft`, { version: held.version, text: current });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ version: held.version, draft: { text: current, editedBy: null } });

    const res = await call(ws.owner, ws, 'POST', `/leads/${held.id}/decide`, { action: 'approve', version: held.version, accountId: account, text: current });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'approved', draft: { editedBy: null, editedAt: null } });
    expect(await eventKinds(ws.owner, ws, held.id)).toEqual([['approved', ws.owner.memberId]]);
    expect((await audits(ws, 'lead.approved'))[0]?.metadata).toMatchObject({ edited: false });
    expect(await audits(ws, 'lead.draft_edited')).toEqual([]);
  });

  it('the holder editing a draft keeps the claim past two hours from claiming', async () => {
    const ws = await newWorkspace('claim-refresh');
    // Lead maintenance covers the workspaces with lead settings.
    const { updatedAt: _updatedAt, industry: _industry, ...settings } = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
    expect((await call(ws.owner, ws, 'PUT', '/topics', settings)).status).toBe(200);
    const operator = await addMember(ws, 'refresh-operator', 'operator');
    const worked = await seedLead(ws, { assignee: operator.memberId });
    const idle = await seedLead(ws, { assignee: operator.memberId });
    await su.query(`update leads set claimed_at = now() - interval '3 hours' where id = any($1::uuid[])`, [[worked.id, idle.id]]);

    expect((await call(operator, ws, 'PATCH', `/leads/${worked.id}/draft`, { version: worked.version, text: 'Đang sửa' })).status).toBe(200);
    // A scheduled pass of the hub may be running: `maintain` returns at once until it ends, so the
    // wait is on the clock, not on a number of calls.
    const deadline = Date.now() + 20_000;
    while ((await leadRow(idle.id)).assignee_member_id !== null) {
      if (Date.now() > deadline) throw new Error('the idle claim was never released');
      await hub.app.get(LeadPipeline).maintain();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await leadRow(worked.id)).toMatchObject({ status: 'drafted', assignee_member_id: operator.memberId, draft_edited_by: operator.memberId });
    const res = await call(operator, ws, 'POST', `/leads/${worked.id}/decide`, { action: 'skip', version: worked.version + 1 });
    expect(res.status).toBe(200);
  });
});
