import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { Client, StreamableHTTPClientTransport, type CallToolResult } from '@modelcontextprotocol/client';
import { LEAD_MARKS_PER_DAY, McpLead, McpLeadList, McpSourceList, type ApiKeyScope, type CreatedApiKey, type LeadDetail, type LeadSettings } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { AutoPoster } from '../../src/modules/approval/app/auto-post.ts';
import { LeadPipeline, LeadStore } from '../../src/modules/leads/index.ts';
import { TOOL_NAMES } from '../../src/modules/mcp/domain/tool-catalog.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { createWorkspace, HUB_ORIGIN, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let hub: TestHub;
/** Superuser: seeds rows and moves clocks without going through RLS. */
let su: pg.Pool;
const logLines: string[] = [];

type Member = SignedUp & { memberId: string };
interface Workspace {
  id: string;
  owner: Member;
}

async function memberOf(ws: string, user: SignedUp): Promise<Member> {
  const { rows } = await su.query<{ id: string }>('select id from member where organization_id = $1 and user_id = $2', [ws, user.userId]);
  return { ...user, memberId: rows[0]!.id };
}

async function newWorkspace(label: string): Promise<Workspace> {
  const owner = await signUp(hub, label);
  const id = await createWorkspace(owner.browser, label);
  return { id, owner: await memberOf(id, owner) };
}

async function addMember(ws: Workspace, label: string, role: string): Promise<Member> {
  const user = await signUp(hub, label);
  expect((await ws.owner.browser.post('/api/auth/organization/invite-member', { email: user.email, role, organizationId: ws.id })).status).toBe(200);
  const { rows } = await su.query<{ id: string }>(`select id from invitation where organization_id = $1 and email = $2 and status = 'pending'`, [ws.id, user.email]);
  expect((await user.browser.post('/api/auth/organization/accept-invitation', { invitationId: rows[0]!.id })).status).toBe(200);
  return memberOf(ws.id, user);
}

const call = (member: SignedUp, ws: Workspace, method: string, pathname: string, json?: unknown) => member.browser.request(`/api/w/${ws.id}${pathname}`, { method, json });

async function createKey(member: SignedUp, ws: Workspace, scopes: ApiKeyScope[] = ['read']): Promise<CreatedApiKey> {
  const res = await call(member, ws, 'POST', '/api-keys', { name: 'Claude', scopes, expiresInDays: null });
  if (res.status !== 201) throw new Error(`create key → ${res.status}: ${await res.text()}`);
  return (await res.json()) as CreatedApiKey;
}

/** An assistant connected with the key; closed at the end of the file. */
const clients: Client[] = [];
async function connect(key: CreatedApiKey, mode: 'legacy' | 'auto' = 'auto'): Promise<Client> {
  const client = new Client({ name: 'test', version: '1' }, { versionNegotiation: { mode } });
  await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', hub.url), { requestInit: { headers: { authorization: `Bearer ${key.secret}` } } }));
  clients.push(client);
  return client;
}

async function use(client: Client, name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

const refusalOf = (result: CallToolResult): string => {
  expect(result.isError).toBe(true);
  expect(result.structuredContent).toBeUndefined();
  return (result.content[0] as { text: string }).text;
};

/** One JSON-RPC message sent by hand. */
const post = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(new URL('/api/mcp', hub.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

interface LeadSeed {
  draft?: string | null;
  status?: string;
  score?: number;
  text?: string;
  assignee?: string;
}

async function seedLead(ws: Workspace, seed: LeadSeed = {}): Promise<{ id: string; version: number }> {
  const nativeId = randomUUID();
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, 'facebook', $2, $3, 'Lan', $4) returning id`,
    [ws.id, nativeId, `https://www.facebook.com/shop/posts/${nativeId}`, seed.text ?? 'Cần làm app bán hàng'],
  );
  const draft = seed.draft === undefined ? `Chào bạn, mã ${randomUUID()}` : seed.draft;
  const { rows } = await su.query<{ id: string; version: number }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at, assignee_member_id, claimed_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) returning id, version`,
    [
      ws.id,
      items[0]!.id,
      seed.status ?? 'drafted',
      seed.score ?? 0.8,
      draft,
      draft === null ? null : 'fake-model',
      draft === null ? null : 'draft@v1',
      draft === null ? null : new Date(),
      seed.assignee ?? null,
      seed.assignee ? new Date() : null,
    ],
  );
  return rows[0]!;
}

async function leadRow(id: string) {
  const { rows } = await su.query<{ status: string; version: number; draft_text: string | null; draft_needs_review: boolean; assignee_member_id: string | null; post_job_id: string | null }>(
    'select status, version, draft_text, draft_needs_review, assignee_member_id, post_job_id from leads where id = $1',
    [id],
  );
  return rows[0]!;
}

async function audits(ws: Workspace, action: string) {
  const { rows } = await su.query<{ actor_id: string | null; target: string | null; metadata: Record<string, unknown> }>(
    'select actor_id, target, metadata from audit_log where workspace_id = $1 and action = $2 order by at, id',
    [ws.id, action],
  );
  return rows;
}

beforeAll(async () => {
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString());
      callback();
    },
  });
  hub = await startTestHub({ logger: createLogger({ level: 'info', destination }) });
});

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close()));
  await hub?.close();
  await su?.end();
});

describe('the endpoint', () => {
  const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };

  it('needs a key: neither nothing, nor a wrong key, nor a signed-in browser opens it', async () => {
    const ws = await newWorkspace('mcp-door');
    expect((await post(list)).status).toBe(401);
    expect((await post(list, { authorization: 'Bearer gfk_nope' })).status).toBe(401);
    expect((await ws.owner.browser.post('/api/mcp', list)).status).toBe(401);
  });

  it('refuses a page of another site, other methods, streams and bodies it cannot take', async () => {
    const ws = await newWorkspace('mcp-refusals');
    const authorization = `Bearer ${(await createKey(ws.owner, ws)).secret}`;
    expect((await post(list, { authorization, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(list, { authorization, origin: HUB_ORIGIN })).status).toBe(200);
    for (const method of ['GET', 'DELETE']) {
      const res = await fetch(new URL('/api/mcp', hub.url), { method, headers: { authorization } });
      expect([res.status, res.headers.get('allow')]).toEqual([405, 'POST']);
    }
    expect((await post('x'.repeat(10), { authorization })).status).toBe(400);
    expect((await post([list], { authorization })).status).toBe(400);
    expect((await post(list, { authorization, 'content-type': 'text/plain' })).status).toBe(400);
    expect((await post({ ...list, params: { pad: 'x'.repeat(110_000) } }, { authorization })).status).toBe(413);
    for (const method of ['subscriptions/listen', 'events/stream']) {
      expect(await (await post({ jsonrpc: '2.0', id: 7, method }, { authorization })).json()).toMatchObject({ id: 7, error: { code: -32601 } });
    }
  });

  it.each(['legacy', 'auto'] as const)('serves the tools to a client of either protocol era (%s)', async (mode) => {
    const ws = await newWorkspace(`mcp-era-${mode}`);
    const client = await connect(await createKey(ws.owner, ws), mode);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name)).toEqual(['lead_list', 'lead_get', 'source_list']);
    for (const tool of tools) expect(tool.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: false });
    expect(McpLeadList.parse((await use(client, 'lead_list')).structuredContent)).toEqual({ items: [], nextCursor: null });
  });
});

describe('which tools a key gets', () => {
  it('needs both the scope of the key and the role of the member, as it is now', async () => {
    const ws = await newWorkspace('mcp-tools');
    const operator = await addMember(ws, 'mcp-tools-operator', 'operator');
    const key = await createKey(operator, ws, ['read', 'draft', 'mark']);
    const client = await connect(key);
    const names = async () => (await client.listTools()).tools.map((tool) => tool.name);
    expect(await names()).toEqual(['lead_list', 'lead_get', 'source_list', 'draft_update', 'lead_mark']);
    const mark = (await client.listTools()).tools.find((tool) => tool.name === 'lead_mark')!;
    expect(mark.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });

    const change = await ws.owner.browser.post('/api/auth/organization/update-member-role', { memberId: operator.memberId, role: 'viewer', organizationId: ws.id });
    expect(change.status).toBe(200);
    expect(await names()).toEqual(['lead_list', 'lead_get', 'source_list']);

    const lead = await seedLead(ws);
    const attempt = () => client.callTool({ name: 'lead_mark', arguments: { id: lead.id, version: lead.version, action: 'skip' } });
    await expect(attempt()).rejects.toThrow(/not found/);
    await expect(attempt()).rejects.toThrow(/not found/);
    expect((await leadRow(lead.id)).status).toBe('drafted');
    // Kept once a minute per key and tool.
    expect(await audits(ws, 'api_key.tool_denied')).toEqual([
      { actor_id: operator.userId, target: key.key.id, metadata: { tool: 'lead_mark', scope: 'mark', permission: 'draft:approve', role: 'viewer', memberId: operator.memberId } },
    ]);
  });

  it('has no tool that approves or posts', async () => {
    expect(TOOL_NAMES).toEqual(['lead_list', 'lead_get', 'source_list', 'draft_update', 'lead_mark']);
    const ws = await newWorkspace('mcp-no-approve');
    const client = await connect(await createKey(ws.owner, ws, ['read', 'draft', 'mark']));
    const lead = await seedLead(ws);
    for (const action of ['approve', 'approved']) {
      expect((await use(client, 'lead_mark', { id: lead.id, version: lead.version, action })).isError).toBe(true);
    }
    expect((await use(client, 'lead_mark', { id: lead.id, version: lead.version, action: 'skip', accountId: randomUUID() })).isError).toBe(true);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version, post_job_id: null });
  });
});

describe('reading', () => {
  it('pages through the leads of its own workspace, best first', async () => {
    const ws = await newWorkspace('mcp-list');
    const other = await newWorkspace('mcp-list-other');
    const foreign = await seedLead(other);
    const ids: string[] = [];
    for (const score of [0.9, 0.8, 0.7]) ids.push((await seedLead(ws, { score, text: `${'dài '.repeat(200)}hết` })).id);
    const client = await connect(await createKey(ws.owner, ws));

    const first = McpLeadList.parse((await use(client, 'lead_list', { limit: 2 })).structuredContent);
    expect(first.items.map((lead) => lead.id)).toEqual(ids.slice(0, 2));
    expect(first.items[0]).toMatchObject({ webUrl: `${HUB_ORIGIN}/w/${ws.id}/leads/${ids[0]}`, channel: 'facebook', score: expect.closeTo(0.9) });
    expect(first.items[0]!.excerpt.length).toBeLessThanOrEqual(301);
    const rest = McpLeadList.parse((await use(client, 'lead_list', { limit: 2, cursor: first.nextCursor })).structuredContent);
    expect(rest).toMatchObject({ items: [{ id: ids[2] }], nextCursor: null });
    expect(McpLeadList.parse((await use(client, 'lead_list', { minScore: 0.85 })).structuredContent).items).toHaveLength(1);

    const whole = McpLead.parse((await use(client, 'lead_get', { id: ids[0] })).structuredContent);
    expect(whole).toMatchObject({ heldBy: null, draft: { needsReview: false }, post: { author: 'Lan', text: expect.stringContaining('hết') } });
    const missing = refusalOf(await use(client, 'lead_get', { id: randomUUID() }));
    expect(refusalOf(await use(client, 'lead_get', { id: foreign.id }))).toBe(missing);
    expect(missing).toMatch(/^NOT_FOUND: /);
    expect(refusalOf(await use(client, 'lead_list', { cursor: 'made-up' }))).toBe('BAD_INPUT: Invalid cursor');
    expect((await use(client, 'lead_list', { limit: 51 })).isError).toBe(true);
  });

  it('lists the own sources of the workspace by name', async () => {
    const ws = await newWorkspace('mcp-sources');
    for (let i = 0; i < 52; i++) {
      await su.query(
        `insert into sources (workspace_id, channel, action, backend, every_minutes, label, params) values ($1, 'reddit', 'subreddit', 'public', 60, $2, $3)`,
        [ws.id, i === 0 ? null : `s${String(i).padStart(2, '0')}`, JSON.stringify({ subreddit: `r${i}` })],
      );
    }
    const client = await connect(await createKey(ws.owner, ws));
    const first = McpSourceList.parse((await use(client, 'source_list')).structuredContent);
    expect(first.items).toHaveLength(50);
    expect(first.items[0]).toMatchObject({ label: 'r0', channel: 'reddit', enabled: true, lastRun: null });
    const second = McpSourceList.parse((await use(client, 'source_list', { cursor: first.nextCursor })).structuredContent);
    expect([second.items.length, second.nextCursor]).toEqual([2, null]);
    expect(refusalOf(await use(client, 'source_list', { cursor: '0' }))).toBe('BAD_INPUT: Invalid cursor');
  });

  it('tells nothing of an unexpected failure, and logs it', async () => {
    const ws = await newWorkspace('mcp-broken');
    const client = await connect(await createKey(ws.owner, ws));
    const store = hub.app.get(LeadStore, { strict: false });
    const { list } = store;
    store.list = async () => {
      const tx = (store as unknown as { tenant: { tx: { execute: (q: string) => Promise<never> } } }).tenant.tx;
      return tx.execute('select broken_column from leads');
    };
    try {
      expect((await use(client, 'lead_list')).content).toEqual([{ type: 'text', text: 'INTERNAL: Internal error' }]);
    } finally {
      store.list = list;
    }
    expect(logLines.join('')).toContain('MCP tool failed');
    expect((await use(client, 'lead_list')).isError).toBeUndefined();
  });
});

describe('writing', () => {
  it('draft_update takes a free lead, marks the draft for review and says who did it', async () => {
    const ws = await newWorkspace('mcp-draft');
    const key = await createKey(ws.owner, ws, ['read', 'draft']);
    const client = await connect(key);
    const lead = await seedLead(ws);
    const updated = McpLead.parse((await use(client, 'draft_update', { id: lead.id, version: lead.version, text: 'Chào bạn, bên mình nhận làm app.' })).structuredContent);
    expect(updated).toMatchObject({ heldBy: 'me', draft: { text: 'Chào bạn, bên mình nhận làm app.', needsReview: true } });
    expect(updated.version).toBeGreaterThan(lead.version);
    expect(await audits(ws, 'lead.draft_edited')).toEqual([
      { actor_id: ws.owner.userId, target: lead.id, metadata: expect.objectContaining({ via: 'mcp', apiKeyId: key.key.id, memberId: ws.owner.memberId }) },
    ]);
    expect(refusalOf(await use(client, 'draft_update', { id: lead.id, version: lead.version, text: 'Cũ' }))).toMatch(/^CONFLICT: /);
    expect((await leadRow(lead.id)).draft_text).toBe('Chào bạn, bên mình nhận làm app.');
  });

  it('never takes a lead over from another member, even for an owner', async () => {
    const ws = await newWorkspace('mcp-held');
    const operator = await addMember(ws, 'mcp-held-operator', 'operator');
    const lead = await seedLead(ws, { assignee: operator.memberId });
    const client = await connect(await createKey(ws.owner, ws, ['read', 'draft', 'mark']));
    expect(McpLead.parse((await use(client, 'lead_get', { id: lead.id })).structuredContent).heldBy).toBe('someone_else');
    expect(refusalOf(await use(client, 'draft_update', { id: lead.id, version: lead.version, text: 'Mới' }))).toBe('CONFLICT: Someone else holds this lead');
    expect(refusalOf(await use(client, 'lead_mark', { id: lead.id, version: lead.version, action: 'skip' }))).toBe('CONFLICT: Someone else holds this lead');
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version, assignee_member_id: operator.memberId });
  });

  it('a person saving the draft, changed or not, clears the review mark; approving does not', async () => {
    const ws = await newWorkspace('mcp-reviewed');
    const client = await connect(await createKey(ws.owner, ws, ['read', 'draft']));
    for (const text of ['Bản AI viết', 'Người sửa lại']) {
      const lead = await seedLead(ws);
      const { version } = McpLead.parse((await use(client, 'draft_update', { id: lead.id, version: lead.version, text: 'Bản AI viết' })).structuredContent);
      expect((await leadRow(lead.id)).draft_needs_review).toBe(true);
      expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version, text })).status).toBe(200);
      const row = await leadRow(lead.id);
      expect(row).toMatchObject({ draft_needs_review: false, draft_text: text });
      expect(row.version).toBeGreaterThan(version);
      const { events } = await ws.owner.browser.getJson<LeadDetail>(`/api/w/${ws.id}/leads/${lead.id}`);
      expect(events.at(-1)).toMatchObject({ kind: 'draft_edited', actor: ws.owner.memberId });
    }
  });

  it('lead_mark skips a lead, or marks it posted by the person, and nothing else', async () => {
    const ws = await newWorkspace('mcp-mark');
    const key = await createKey(ws.owner, ws, ['read', 'mark']);
    const client = await connect(key);
    const skipped = await seedLead(ws);
    const byHand = await seedLead(ws);
    expect(McpLead.parse((await use(client, 'lead_mark', { id: skipped.id, version: skipped.version, action: 'skip' })).structuredContent).status).toBe('skipped');
    const posted = McpLead.parse((await use(client, 'lead_mark', { id: byHand.id, version: byHand.version, action: 'posted_manually', text: 'Mình đã trả lời' })).structuredContent);
    expect(posted).toMatchObject({ status: 'posted', draft: { text: 'Mình đã trả lời' } });
    for (const action of ['lead.skipped', 'lead.posted_manually']) {
      expect(await audits(ws, action)).toEqual([expect.objectContaining({ metadata: expect.objectContaining({ via: 'mcp', apiKeyId: key.key.id }) })]);
    }
    expect((await client.listTools()).tools.map((tool) => tool.name)).not.toContain('draft_update');
  });

  it('a key marks only so many leads a day; a refused mark does not count', async () => {
    const ws = await newWorkspace('mcp-mark-limit');
    const { key, secret } = await createKey(ws.owner, ws, ['read', 'mark']);
    const client = await connect({ key, secret });
    const count = async () => (await su.query<{ marks_count: number }>('select marks_count from api_keys where id = $1', [key.id])).rows[0]!.marks_count;
    const [one, two, three] = [await seedLead(ws), await seedLead(ws), await seedLead(ws)];
    const mark = (lead: { id: string; version: number }) => use(client, 'lead_mark', { id: lead.id, version: lead.version, action: 'skip' });

    expect(refusalOf(await mark({ ...one, version: one.version + 5 }))).toMatch(/^CONFLICT: /);
    expect(await count()).toBe(0);
    await mark(one);
    expect(await count()).toBe(1);
    await su.query('update api_keys set marks_count = $2 where id = $1', [key.id, LEAD_MARKS_PER_DAY]);
    expect(refusalOf(await mark(two))).toMatch(/^DAILY_LIMIT_REACHED: /);
    expect([(await leadRow(two.id)).status, await count()]).toEqual(['drafted', LEAD_MARKS_PER_DAY]);
    // The next day starts again.
    await su.query(`update api_keys set marks_day = marks_day - 1 where id = $1`, [key.id]);
    expect((await mark(three)).isError).toBeUndefined();
    expect(await count()).toBe(1);
  });
});

describe('auto-post and what an assistant wrote', () => {
  /** An aged account on a machine that posts. */
  async function postingAccount(ws: Workspace): Promise<{ accountId: string; agentId: string }> {
    const created = await call(ws.owner, ws, 'POST', '/accounts', { platform: 'facebook', handle: `page-${randomUUID().slice(0, 8)}` });
    expect(created.status).toBe(201);
    const { id: accountId } = (await created.json()) as { id: string };
    const { rows } = await su.query<{ id: string }>(
      `insert into agents (workspace_id, owner_user_id, hostname, os, version, secret_hash, writes, last_seen_at) values ($1, $2, 'laptop', 'darwin', '1.0.0', 'x', true, now()) returning id`,
      [ws.id, ws.owner.userId],
    );
    const agentId = rows[0]!.id;
    await su.query(`insert into agent_profiles (workspace_id, agent_id, name) values ($1, $2, 'Default')`, [ws.id, agentId]);
    await su.query(`update social_accounts set agent_id = $2, profile = 'Default', created_at = '2026-10-01T00:00:00Z' where id = $1`, [accountId, agentId]);
    return { accountId, agentId };
  }

  /** A workspace that auto-posts, whose claims are released after two hours. */
  async function autoPosting(label: string) {
    const ws = await newWorkspace(label);
    const { updatedAt: _updatedAt, industry: _industry, ...topics } = await ws.owner.browser.getJson<LeadSettings>(`/api/w/${ws.id}/topics`);
    expect((await call(ws.owner, ws, 'PUT', '/topics', topics)).status).toBe(200);
    const account = await postingAccount(ws);
    const settings = { activeHours: [0, 23], autoPost: { enabled: true, threshold: 0.5, accounts: [account.accountId] }, acceptTos: true };
    expect((await call(ws.owner, ws, 'PUT', '/settings/outreach', settings)).status).toBe(200);
    return { ws, client: await connect(await createKey(ws.owner, ws, ['read', 'draft'])), ...account };
  }

  /** The member leaves the lead alone for over two hours: the hub puts it back in the pool. */
  async function abandon(leadId: string): Promise<void> {
    await su.query(`update leads set claimed_at = now() - interval '3 hours' where id = $1`, [leadId]);
    // A scheduled pass may be running: `maintain` returns at once until it ends.
    const deadline = Date.now() + 20_000;
    while ((await leadRow(leadId)).assignee_member_id !== null) {
      if (Date.now() > deadline) throw new Error('the claim was never released');
      await hub.app.get(LeadPipeline).maintain();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const written = async (client: Client, lead: { id: string; version: number }) =>
    McpLead.parse((await use(client, 'draft_update', { id: lead.id, version: lead.version, text: `AI viết ${randomUUID()}` })).structuredContent);

  it('leaves it alone once the lead is back in the pool, until a person has looked at it', async () => {
    const { ws, client } = await autoPosting('mcp-auto');
    const lead = await seedLead(ws, { score: 0.95 });
    const plain = await seedLead(ws, { score: 0.9 });
    await written(client, lead);
    await abandon(lead.id);
    await hub.app.get(AutoPoster).run();
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', assignee_member_id: null, draft_needs_review: true });
    expect((await leadRow(plain.id)).status).toBe('approved');

    const { version, draft_text: text } = await leadRow(lead.id);
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version, text })).status).toBe(200);
    await abandon(lead.id);
    await hub.app.get(AutoPoster).run();
    expect((await leadRow(lead.id)).status).toBe('approved');
  });

  it.each(['account deleted', 'machine revoked'] as const)('still leaves it alone after a person approved it and the approval was taken back (%s)', async (how) => {
    const { ws, client, accountId, agentId } = await autoPosting(`mcp-auto-${how.split(' ')[0]}`);
    const lead = await seedLead(ws, { score: 0.95 });
    const { version } = await written(client, lead);
    expect((await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'approve', version, accountId })).status).toBe(200);
    const undone = how === 'account deleted' ? await call(ws.owner, ws, 'DELETE', `/accounts/${accountId}`) : await call(ws.owner, ws, 'POST', `/agents/${agentId}/revoke`);
    expect(undone.status, await undone.text()).toBe(204);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', draft_needs_review: true });

    // Another account posts for the workspace from now on.
    const next = await postingAccount(ws);
    await su.query(`delete from outreach_auto_accounts where workspace_id = $1`, [ws.id]);
    await su.query(`insert into outreach_auto_accounts (workspace_id, platform, account_id) values ($1, 'facebook', $2)`, [ws.id, next.accountId]);
    const plain = await seedLead(ws, { score: 0.9 });
    await abandon(lead.id);
    await hub.app.get(AutoPoster).run();
    expect((await leadRow(lead.id)).status).toBe('drafted');
    expect((await leadRow(plain.id)).status).toBe('approved');
  });
});
