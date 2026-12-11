import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { LinkCode, MemberLinkList, ZaloIntegration } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ZALO_REPLIES } from '../../src/modules/approval/adapters/zalo/notice-render.ts';
import { ZaloBots } from '../../src/modules/approval/adapters/zalo/zalo-bots.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { startFakeZalo, type FakeZalo, type ZaloCall } from '../fake-zalo-api.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let fake: FakeZalo;
let hub: TestHub;
/** Superuser: sets up rows the tests need (posts, leads, links) without going through RLS. */
let su: pg.Pool;
/** hub_system, which reads the signal log. */
let systemPool: pg.Pool;
/** Every log line of the hub, to check that no token ever reaches a log. */
const logLines: string[] = [];
/** Every token handed to the hub, valid or not. */
const tokens: string[] = [];
const LOCK_KEY = `zalo-test-${randomUUID()}`;
const QUOTA_MS = 2000;
const ZALO = { lockKey: LOCK_KEY, retryMs: 200, sweepMs: 500, restartMs: 300, pollSeconds: 1, quotaMs: QUOTA_MS };
const vi = ZALO_REPLIES.vi;

type Member = SignedUp & { memberId: string };

interface Workspace {
  id: string;
  owner: Member;
}

interface Bot {
  token: string;
  id: string;
  name: string;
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

/** A drafted facebook lead whose author, post and draft must never reach Zalo. */
async function seedLead(ws: Workspace): Promise<{ id: string; version: number; draft: string; author: string; post: string }> {
  const nativeId = randomUUID();
  const author = `Tác giả ${nativeId.slice(0, 6)}`;
  const post = `Cần làm app ${nativeId.slice(0, 6)}`;
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, 'facebook', $2, $3, $4, $5) returning id`,
    [ws.id, nativeId, `https://example.test/${nativeId}`, author, post],
  );
  const draft = `Draft ${nativeId.slice(0, 8)}`;
  const { rows } = await su.query<{ id: string; version: number }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at)
     values ($1, $2, 'drafted', 0.8, $3, 'fake-model', 'draft@v1', now()) returning id, version`,
    [ws.id, items[0]!.id, draft],
  );
  return { ...rows[0]!, draft, author, post };
}

async function until<T>(check: () => Promise<T | undefined | null | false> | T | undefined | null | false, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const bots = () => hub.app.get(ZaloBots, { strict: false });

/** Returns once a notice sync of the workspace's bot that started after the call has finished. */
async function afterSyncs(ws: Workspace): Promise<void> {
  const target = bots().syncsOf(ws.id) + 2;
  await until(() => bots().syncsOf(ws.id) >= target, 10_000);
}

/** A bot known to the fake; its token has the shape Zalo Bot Creator gives. */
function newBot(): Bot {
  const id = `7${String(randomInt(1e9)).padStart(9, '0')}${String(randomInt(1e9)).padStart(9, '0')}`;
  const bot = { token: `${id}:${randomBytes(48).toString('base64url').replace(/[-_]/g, 'x').slice(0, 64)}`, id, name: `Gom Feed ${id.slice(-4)}` };
  fake.registerBot(bot.token, { id, accountName: `bot.${id.slice(-6)}`, displayName: bot.name });
  tokens.push(bot.token);
  return bot;
}

const secretOf = (token: string) => token.split(':')[1]!;

async function configure(ws: Workspace, bot = newBot()): Promise<Bot> {
  const res = await call(ws.owner, ws, 'PUT', '/integrations/zalo', { token: bot.token });
  if (res.status !== 200) throw new Error(`PUT integrations/zalo → ${res.status}: ${await res.text()}`);
  await until(() => fake.polls(bot.token).open);
  return bot;
}

const integrationOf = async (ws: Workspace) => (await call(ws.owner, ws, 'GET', '/integrations/zalo').then((r) => r.json())) as ZaloIntegration;

/** A Zalo chat id: 20 hex characters. */
const newChat = () => randomBytes(10).toString('hex');

const messagesTo = (bot: Bot, chat: string, after = 0): ZaloCall[] =>
  fake
    .sent(bot.token)
    .slice(after)
    .filter((c) => c.method === 'sendMessage' && c.body.chat_id === chat && c.result !== undefined);

/** Says `text` in the chat and returns the bot's answer. */
async function ask(bot: Bot, chat: string, text: string, chatType?: string): Promise<string> {
  const after = fake.sent(bot.token).length;
  fake.pushMessage(bot.token, { chatId: chat, text, chatType });
  const found = await until(() => fake.sent(bot.token).slice(after).find((c) => c.method === 'sendMessage' && c.body.chat_id === chat));
  return String(found.body.text);
}

async function linkCode(ws: Workspace, member: Member): Promise<LinkCode> {
  const res = await call(member, ws, 'POST', '/me/links/codes', { channel: 'zalo' });
  if (res.status !== 201) throw new Error(`POST me/links/codes → ${res.status}: ${await res.text()}`);
  return (await res.json()) as LinkCode;
}

async function link(ws: Workspace, bot: Bot, member: Member, chat = newChat()): Promise<string> {
  const code = await linkCode(ws, member);
  expect(code.deepLink).toBeNull();
  expect(await ask(bot, chat, `/link ${code.code}`)).toMatch(/^Đã liên kết với .+ dưới tên .+\.\nĐây là bot tự động của Gom Feed/);
  return chat;
}

async function linkDirectly(ws: Workspace, member: Member, chat = newChat()): Promise<string> {
  await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id, display) values ($1, $2, 'zalo', $3, 'direct')`, [ws.id, member.memberId, chat]);
  return chat;
}

const linksOf = async (ws: Workspace) =>
  (await su.query<{ member_id: string; chat_id: string; blocked_at: Date | null }>(`select member_id, chat_id, blocked_at from member_links where workspace_id = $1 and channel = 'zalo'`, [ws.id]))
    .rows;

const webUrlOf = (ws: Workspace, leadId: string) => `${hub.config.BETTER_AUTH_URL}/w/${ws.id}/leads/${leadId}`;

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 1 });
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  fake = await startFakeZalo();
  const logger = createLogger({ name: 'hub-zalo-test', level: 'debug', destination: { write: (line: string) => void logLines.push(line) } });
  hub = await startTestHub({ env: { HUB_ZALO_API_ROOT: fake.url }, zalo: ZALO, logger });
  await until(() => bots().leading);
});

afterAll(async () => {
  await hub?.close();
  await fake?.close();
  await su?.end();
  await systemPool?.end();
});

describe('zalo integration settings', () => {
  it('rejects a token Zalo refuses, and a bot already connected elsewhere', async () => {
    const ws = await newWorkspace('zl-settings');
    const unknown = `7${'1'.repeat(18)}:${'A'.repeat(64)}`;
    tokens.push(unknown);
    const refused = await call(ws.owner, ws, 'PUT', '/integrations/zalo', { token: unknown });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    expect((await call(ws.owner, ws, 'PUT', '/integrations/zalo', { token: 'not-a-token' })).status).toBe(400);

    const bot = await configure(ws);
    expect(await integrationOf(ws)).toMatchObject({ configured: true, botId: bot.id, botName: bot.name, tokenLast4: bot.token.slice(-4), status: 'ok', lastError: null });

    const other = await newWorkspace('zl-settings-other');
    const sameBot = { token: `${bot.id}:${'B'.repeat(64)}`, id: bot.id, name: bot.name };
    fake.registerBot(sameBot.token, { id: bot.id, accountName: 'bot.same', displayName: bot.name });
    tokens.push(sameBot.token);
    const taken = await call(other.owner, other, 'PUT', '/integrations/zalo', { token: sameBot.token });
    expect(taken.status).toBe(409);
  });

  it('never returns the token, and refuses an operator with an audited 403', async () => {
    const ws = await newWorkspace('zl-token');
    const bot = await configure(ws);
    expect(await call(ws.owner, ws, 'GET', '/integrations/zalo').then((r) => r.text())).not.toContain(secretOf(bot.token));
    const operator = await addMember(ws, 'zl-token-operator', 'operator');
    expect((await call(operator, ws, 'PUT', '/integrations/zalo', { token: bot.token })).status).toBe(403);
    expect((await call(operator, ws, 'DELETE', '/integrations/zalo')).status).toBe(403);
    expect((await call(operator, ws, 'GET', '/integrations/zalo')).status).toBe(403);
    const { rows } = await su.query(`select 1 from audit_log where workspace_id = $1 and action = 'zalo.configure_denied'`, [ws.id]);
    expect(rows).toHaveLength(2);
  });

  it('drops the Zalo links when the bot is removed, with its secret', async () => {
    const ws = await newWorkspace('zl-remove');
    const bot = await configure(ws);
    await link(ws, bot, ws.owner);
    expect(await linksOf(ws)).toHaveLength(1);
    expect((await call(ws.owner, ws, 'DELETE', '/integrations/zalo')).status).toBe(204);
    expect(await linksOf(ws)).toEqual([]);
    const { rows } = await su.query(`select 1 from secrets where workspace_id = $1 and name = 'zalo.bot'`, [ws.id]);
    expect(rows).toEqual([]);
    await until(() => !fake.polls(bot.token).open);
    expect((await call(ws.owner, ws, 'POST', '/me/links/codes', { channel: 'zalo' })).status).toBe(400);
  });
});

describe('zalo links', () => {
  it('links with /link and a code, says what the bot sends, and lists the channel', async () => {
    const ws = await newWorkspace('zl-link');
    const bot = await configure(ws);
    const list = (await call(ws.owner, ws, 'GET', '/me/links').then((r) => r.json())) as MemberLinkList;
    expect(list.zalo).toEqual({ available: true, botName: bot.name });
    const chat = await link(ws, bot, ws.owner);
    expect(await linksOf(ws)).toEqual([{ member_id: ws.owner.memberId, chat_id: chat, blocked_at: null }]);

    expect(await ask(bot, newChat(), '/link ABCD-EFGH')).toBe(vi.invalidCode);
    expect(await ask(bot, newChat(), 'xin chào')).toBe(vi.help);
    expect(await ask(bot, newChat(), '/link 1234', 'GROUP')).toBe(vi.privateOnly);
    expect(await ask(bot, chat, '/unlink')).toBe(vi.unlinked);
    expect(await linksOf(ws)).toEqual([]);
  });
});

describe('zalo notices', () => {
  it('sends one message per new lead to each linked approver, with no lead content, and nothing when it changes', async () => {
    const ws = await newWorkspace('zl-notice');
    const bot = await configure(ws);
    const viewer = await addMember(ws, 'zl-notice-viewer', 'viewer');
    const ownerChat = await link(ws, bot, ws.owner);
    const viewerChat = await linkDirectly(ws, viewer);
    const before = await lastSignalId(systemPool);
    const lead = await seedLead(ws);

    const [notice] = await until(() => {
      const sent = messagesTo(bot, ownerChat).filter((c) => String(c.body.text).includes(lead.id));
      return sent.length > 0 ? sent : undefined;
    });
    const text = String(notice!.body.text);
    expect(text).toBe(`Gom Feed: có khách tiềm năng mới trên Facebook (điểm 80/100).\nXem và duyệt trên web: ${webUrlOf(ws, lead.id)}`);
    for (const content of [lead.draft, lead.author, lead.post]) expect(text).not.toContain(content);

    expect((await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version })).status).toBe(200);
    await afterSyncs(ws);
    expect(messagesTo(bot, ownerChat).filter((c) => String(c.body.text).includes(lead.id))).toHaveLength(1);
    expect(messagesTo(bot, viewerChat)).toEqual([]);
    const notices = (await signalsAfter(systemPool, before, 'notice')).filter((s) => s.workspace_id === ws.id);
    expect(notices.map((s) => s.payload)).toEqual([{ workspaceId: ws.id, via: 'zalo' }]);
  });

  it('says a reply came, without its text or author', async () => {
    const ws = await newWorkspace('zl-reply');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    const nativeId = randomUUID();
    const { rows: items } = await su.query<{ id: string }>(
      `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, 'facebook', $2, $3, 'Lan', 'Cần làm app') returning id`,
      [ws.id, nativeId, `https://www.facebook.com/shop/posts/${nativeId}`],
    );
    const { rows: leads } = await su.query<{ id: string }>(
      `insert into leads (workspace_id, item_id, status, score, draft_text, assignee_member_id, approved_by, approved_at)
       values ($1, $2, 'posted', 0.9, 'Chào bạn', $3, $3, now()) returning id`,
      [ws.id, items[0]!.id, ws.owner.memberId],
    );
    const { rows: comments } = await su.query<{ id: string }>(
      `insert into posted_comments (workspace_id, lead_id, item_id, job_id, account_id, comment_url, text, posted_at)
       values ($1, $2, $3, $4, null, $5, 'Chào bạn', now()) returning id`,
      [ws.id, leads[0]!.id, items[0]!.id, randomUUID(), `https://www.facebook.com/shop/posts/${nativeId}?comment_id=1`],
    );
    const { rows: replies } = await su.query<{ id: string }>(
      `insert into comment_replies (workspace_id, posted_comment_id, lead_id, platform, dedupe_key, author, text, url)
       values ($1, $2, $3, 'facebook', 'k1', 'Trần Minh', 'Giá bao nhiêu vậy em?', 'https://www.facebook.com/r/1') returning id`,
      [ws.id, comments[0]!.id, leads[0]!.id],
    );
    await su.query(`insert into reply_notifications (workspace_id, reply_id, member_id, channel) values ($1, $2, $3, 'zalo')`, [ws.id, replies[0]!.id, ws.owner.memberId]);

    const sent = await until(() => messagesTo(bot, chat).find((c) => String(c.body.text).includes('phản hồi mới trên')), 8000);
    const text = String(sent.body.text);
    expect(text).toContain(webUrlOf(ws, leads[0]!.id));
    for (const content of ['Trần Minh', 'Giá bao nhiêu', 'facebook.com/r/1']) expect(text).not.toContain(content);
  });

  it('marks the link blocked on 410 and sends again once the user writes', async () => {
    const ws = await newWorkspace('zl-blocked');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    fake.failNext(bot.token, 'sendMessage', { error_code: 410, description: 'The chat_id is invaild' });
    const lead = await seedLead(ws);
    await until(async () => (await linksOf(ws))[0]?.blocked_at);
    await afterSyncs(ws);
    expect(messagesTo(bot, chat).filter((c) => String(c.body.text).includes(lead.id))).toEqual([]);

    expect(await ask(bot, chat, 'xin chào')).toBe(vi.help);
    expect((await linksOf(ws))[0]?.blocked_at).toBeNull();
    await until(() => messagesTo(bot, chat).find((c) => String(c.body.text).includes(lead.id)));
  });

  it('shows the quota on the settings page, sends nothing meanwhile, then sends the notice once', async () => {
    const ws = await newWorkspace('zl-quota');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    fake.failNext(bot.token, 'sendMessage', { error_code: 429, description: 'Too many requests' });
    const lead = await seedLead(ws);
    const quota = await until(async () => {
      const current = await integrationOf(ws);
      return current.status === 'quota' ? current : undefined;
    });
    expect(quota.lastError).toContain('429');
    expect(quota.lastErrorCode).toBe('RATE_LIMITED');
    const attempts = () => fake.sent(bot.token).filter((c) => c.method === 'sendMessage' && String(c.body.text).includes(lead.id));
    expect(attempts()).toHaveLength(1);
    // Sweeps go on during the quota without trying again.
    await new Promise((resolve) => setTimeout(resolve, QUOTA_MS / 2));
    expect(attempts()).toHaveLength(1);

    // The real quota lasts an hour, longer than a reserved card waits before it is sent again.
    await su.query(`update approval_cards set updated_at = now() - interval '3 minutes' where workspace_id = $1`, [ws.id]);
    await until(() => messagesTo(bot, chat).find((c) => String(c.body.text).includes(lead.id)), QUOTA_MS + 5000);
    await until(async () => (await integrationOf(ws)).status === 'ok');
    await afterSyncs(ws);
    expect(attempts().map((c) => c.result !== undefined)).toEqual([false, true]);
  });

  it('shows a failed poll, then clears it once a poll works again', async () => {
    const ws = await newWorkspace('zl-poll-error');
    const bot = await configure(ws);
    fake.failNext(bot.token, 'getUpdates', { error_code: 502, description: 'Bad Gateway' });
    const failing = await until(async () => {
      const current = await integrationOf(ws);
      return (current.lastError ?? '').includes('Bad Gateway') ? current : undefined;
    });
    expect(failing.lastErrorCode).toBe('UPSTREAM_BROKEN');
    const integration = await until(async () => {
      const current = await integrationOf(ws);
      return current.lastError === null ? current : undefined;
    });
    expect(integration).toMatchObject({ status: 'ok', lastErrorCode: null });
  });

  it('stops the bot on 401 and keeps the token out of the recorded error', async () => {
    const ws = await newWorkspace('zl-unauthorized');
    const bot = await configure(ws);
    await link(ws, bot, ws.owner);
    fake.failNext(bot.token, 'sendMessage', { error_code: 401, description: `Unauthorized ${bot.token}` });
    await seedLead(ws);
    const integration = await until(async () => {
      const current = await integrationOf(ws);
      return current.status === 'unauthorized' ? current : undefined;
    });
    expect(integration.lastError).toBeTruthy();
    expect(integration.lastErrorCode).toBe('NEED_SETUP');
    expect(integration.lastError).not.toContain(secretOf(bot.token));
    await until(() => !fake.polls(bot.token).open);
    expect(bots().workspaces).not.toContain(ws.id);
    const list = (await call(ws.owner, ws, 'GET', '/me/links').then((r) => r.json())) as MemberLinkList;
    expect(list.zalo.available).toBe(false);
    // Saving the token again runs the bot again.
    await configure(ws, bot);
    expect((await integrationOf(ws)).status).toBe('ok');
  });
});

describe('zalo logs', () => {
  it('never contain a token', () => {
    expect(logLines.length).toBeGreaterThan(0);
    const all = logLines.join('\n');
    for (const token of tokens) expect(all).not.toContain(secretOf(token));
  });
});
