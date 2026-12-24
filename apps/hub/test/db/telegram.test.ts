import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { LinkCode, TelegramIntegration } from '@gomfeed/contracts';
import net from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { callbackKey, encodeCallback, type CallbackPayload } from '../../src/modules/approval/adapters/telegram/callback-data.ts';
import { TelegramBots } from '../../src/modules/approval/adapters/telegram/telegram-bots.ts';
import { MESSAGES } from '../../src/modules/approval/adapters/telegram/telegram-updates.ts';
import { startFakeTelegram, type FakeTelegram, type SentCall } from '../fake-telegram-api.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let fake: FakeTelegram;
let hub: TestHub;
/** Superuser: sets up rows the tests need (posts, leads, agents, links) without going through RLS. */
let su: pg.Pool;
/** hub_system, which reads the signal log. */
let systemPool: pg.Pool;
/** Only this file runs bots, under its own lock key, so no other test file's hub leads them. */
const LOCK_KEY = `telegram-test-${randomUUID()}`;
const TELEGRAM = { lockKey: LOCK_KEY, retryMs: 200, sweepMs: 500, restartMs: 300, conflictClearMs: 1500 };

type Member = SignedUp & { memberId: string };

interface Workspace {
  id: string;
  owner: Member;
}

interface Bot {
  token: string;
  id: number;
  username: string;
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

/** A drafted facebook lead in the pool, with a draft no other lead has (to tell the cards apart). */
async function seedLead(ws: Workspace, assignee: string | null = null): Promise<{ id: string; version: number; draft: string }> {
  const nativeId = randomUUID();
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, 'facebook', $2, $3, 'Lan', 'Cần làm app') returning id`,
    [ws.id, nativeId, `https://example.test/${nativeId}`],
  );
  const draft = `Draft ${nativeId.slice(0, 8)}`;
  const { rows } = await su.query<{ id: string; version: number }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at, assignee_member_id, claimed_at)
     values ($1, $2, 'drafted', 0.8, $3, 'fake-model', 'draft@v1', now(), $4, $5) returning id, version`,
    [ws.id, items[0]!.id, draft, assignee, assignee ? new Date() : null],
  );
  return { ...rows[0]!, draft };
}

/** An account of the owner, logged in on an agent with posting on: approving with it queues a comment. */
async function createAccount(ws: Workspace, handle: string): Promise<string> {
  const res = await call(ws.owner, ws, 'POST', '/accounts', { platform: 'facebook', handle });
  if (res.status !== 201) throw new Error(`create account → ${res.status}: ${await res.text()}`);
  const id = ((await res.json()) as { id: string }).id;
  const { rows } = await su.query<{ id: string }>(
    `insert into agents (workspace_id, owner_user_id, hostname, os, version, secret_hash, writes) values ($1, $2, 'laptop', 'darwin', '1.0.0', 'x', true) returning id`,
    [ws.id, ws.owner.userId],
  );
  await su.query(`insert into agent_profiles (workspace_id, agent_id, name) values ($1, $2, 'Default')`, [ws.id, rows[0]!.id]);
  await su.query(`update social_accounts set agent_id = $2, profile = 'Default' where id = $1`, [id, rows[0]!.id]);
  return id;
}

async function leadRow(id: string) {
  const { rows } = await su.query<{ status: string; version: number; draft_text: string | null; assignee_member_id: string | null }>(
    'select status, version, draft_text, assignee_member_id from leads where id = $1',
    [id],
  );
  return rows[0]!;
}

async function audits(ws: Workspace, like: string) {
  const { rows } = await su.query<{ action: string; actor_type: string; actor_id: string | null; target: string | null; metadata: Record<string, unknown> }>(
    `select action, actor_type, actor_id, target, metadata from audit_log where workspace_id = $1 and action like $2 order by at, id`,
    [ws.id, like],
  );
  return rows;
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

const bots = () => hub.app.get(TelegramBots, { strict: false });

/**
 * Waits until the leader finished `count` more full sweeps (reconcile and card sync of every
 * bot): whatever the hub would do on its own has had its chance by then.
 */
async function afterSweeps(count = 2): Promise<void> {
  const target = bots().progress.sweeps + count;
  await until(() => bots().progress.sweeps >= target, 10_000);
}

/** Returns once a card sync of the workspace's bot started after the call has finished. */
async function afterSyncs(ws: Workspace): Promise<void> {
  const target = bots().syncsOf(ws.id) + 2;
  await until(() => bots().syncsOf(ws.id) >= target, 10_000);
}

/** A bot known to the fake; its token has the shape BotFather gives. */
function newBot(id = 6_000_000_000 + randomInt(1_000_000_000)): Bot {
  const bot = { token: `${id}:${randomBytes(27).toString('base64url')}`, id, username: `bot${id}_bot` };
  fake.registerBot(bot.token, { id: bot.id, username: bot.username });
  return bot;
}

/** Connects a bot to the workspace and waits until the leader polls it. */
async function configure(ws: Workspace, bot = newBot()): Promise<Bot> {
  const res = await call(ws.owner, ws, 'PUT', '/integrations/telegram', { token: bot.token });
  if (res.status !== 200) throw new Error(`PUT integrations/telegram → ${res.status}: ${await res.text()}`);
  await until(() => fake.polls(bot.token).open);
  return bot;
}

const newChat = () => 100_000_000 + randomInt(1_000_000_000);
let nextMessageId = 1;
let nextQueryId = 1;

const sameChat = (body: Record<string, unknown>, chat: number) => String(body.chat_id) === String(chat);

/** The user of a private chat writes to the bot. */
function say(bot: Bot, chat: number, text: string, replyTo?: number): void {
  const from = { id: chat, is_bot: false, first_name: `user${chat}`, username: `user${chat}` };
  fake.pushUpdate(bot.token, {
    message: {
      message_id: nextMessageId++,
      date: Math.floor(Date.now() / 1000),
      chat: { id: chat, type: 'private', first_name: from.first_name },
      from,
      text,
      ...(replyTo === undefined
        ? {}
        : {
            reply_to_message: {
              message_id: replyTo,
              date: Math.floor(Date.now() / 1000),
              chat: { id: chat, type: 'private' },
              from: { id: bot.id, is_bot: true, first_name: bot.username, username: bot.username },
              text: 'prompt',
            },
          }),
    },
  });
}

/** What the bot answered in the chat next (calls made before `after` are ignored). */
async function reply(bot: Bot, chat: number, after: number): Promise<string> {
  const found = await until(() =>
    fake
      .sent(bot.token)
      .slice(after)
      .find((c) => c.method === 'sendMessage' && sameChat(c.body, chat) && !hasKeyboard(c)),
  );
  return String(found.body.text);
}

/** Says `text` and returns the bot's answer. */
async function ask(bot: Bot, chat: number, text: string, replyTo?: number): Promise<string> {
  const after = fake.sent(bot.token).length;
  say(bot, chat, text, replyTo);
  return reply(bot, chat, after);
}

async function linkCode(ws: Workspace, member: Member): Promise<LinkCode> {
  const res = await call(member, ws, 'POST', '/me/links/codes', { channel: 'telegram' });
  if (res.status !== 201) throw new Error(`POST me/links/codes → ${res.status}: ${await res.text()}`);
  return (await res.json()) as LinkCode;
}

async function link(ws: Workspace, bot: Bot, member: Member, chat = newChat()): Promise<number> {
  const code = await linkCode(ws, member);
  expect(code.deepLink).toBe(`https://t.me/${bot.username}?start=${code.code}`);
  expect(await ask(bot, chat, `/start ${code.code}`)).toMatch(/^Linked to .+ as .+\. New leads to approve will show up here\.$/);
  return chat;
}

interface Button {
  text: string;
  callback_data?: string;
  url?: string;
}

const keyboardOf = (c: SentCall): Button[][] | null => {
  const markup = c.body.reply_markup as { inline_keyboard?: Button[][] } | undefined;
  return markup?.inline_keyboard ?? null;
};
const hasKeyboard = (c: SentCall) => keyboardOf(c) !== null;
const messageIdOf = (c: SentCall) => (c.result as { message_id: number } | undefined)?.message_id ?? Number(c.body.message_id);

interface Card {
  messageId: number;
  text: string;
  keyboard: Button[][] | null;
}

/** The card of the lead in the chat as Telegram shows it now (its last successful send or edit). */
function cardIn(bot: Bot, chat: number, draft: string): Card | undefined {
  const calls = fake.sent(bot.token).filter((c) => c.result !== undefined && sameChat(c.body, chat));
  const sent = calls.find((c) => c.method === 'sendMessage' && String(c.body.text).includes(draft));
  if (!sent) return undefined;
  const messageId = messageIdOf(sent);
  let card: Card = { messageId, text: String(sent.body.text), keyboard: keyboardOf(sent) };
  for (const c of calls) {
    if (messageIdOf(c) !== messageId || c === sent) continue;
    if (c.method === 'editMessageText') card = { messageId, text: String(c.body.text), keyboard: keyboardOf(c) };
    if (c.method === 'editMessageReplyMarkup') card = { ...card, keyboard: keyboardOf(c) };
  }
  return card;
}

const waitCard = (bot: Bot, chat: number, draft: string, check: (card: Card) => boolean = () => true, ms?: number) =>
  until(() => {
    const card = cardIn(bot, chat, draft);
    return card && check(card) ? card : undefined;
  }, ms);

const button = (card: Card, text: string | RegExp): string => {
  const found = (card.keyboard ?? []).flat().find((b) => (typeof text === 'string' ? b.text === text : text.test(b.text)));
  if (!found?.callback_data) throw new Error(`no "${String(text)}" button on the card: ${JSON.stringify(card.keyboard)}`);
  return found.callback_data;
};
const buttonTexts = (card: Card) => (card.keyboard ?? []).flat().map((b) => b.text);

/** The user presses a button; returns the bot's answer to the press. */
async function press(bot: Bot, chat: number, messageId: number, data: string): Promise<{ text: string; alert: boolean }> {
  const id = `q${nextQueryId++}`;
  fake.pushUpdate(bot.token, {
    callback_query: {
      id,
      from: { id: chat, is_bot: false, first_name: `user${chat}` },
      chat_instance: String(chat),
      data,
      message: { message_id: messageId, date: Math.floor(Date.now() / 1000), chat: { id: chat, type: 'private' }, text: 'card' },
    },
  });
  const answered = await fake.waitFor(bot.token, (c) => c.method === 'answerCallbackQuery' && c.body.callback_query_id === id);
  return { text: String(answered.body.text ?? ''), alert: answered.body.show_alert === true };
}

/** A button the hub would sign for this chat (to press one no card carried). */
const sign = (ws: Workspace, bot: Bot, chat: number, payload: CallbackPayload) => encodeCallback(callbackKey(hub.config.HUB_KEK, ws.id), payload, String(chat), String(bot.id));

/** Links a member straight in the database: for a role that cannot get a code. */
async function linkDirectly(ws: Workspace, member: Member, chat = newChat()): Promise<number> {
  await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id, display) values ($1, $2, 'telegram', $3, 'direct')`, [ws.id, member.memberId, String(chat)]);
  return chat;
}

const linksOf = async (ws: Workspace) =>
  (await su.query<{ member_id: string; chat_id: string; blocked_at: Date | null }>(`select member_id, chat_id, blocked_at from member_links where workspace_id = $1`, [ws.id])).rows;

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 1 });
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 3 });
  fake = await startFakeTelegram();
  hub = await startTestHub({ env: { HUB_TELEGRAM_API_ROOT: fake.url }, telegram: TELEGRAM });
  await until(() => bots().leading);
});

afterAll(async () => {
  await hub?.close();
  await fake?.close();
  await su?.end();
  await systemPool?.end();
});

describe('telegram integration settings', () => {
  it('rejects a token Telegram refuses, and a bot already connected elsewhere', async () => {
    const ws = await newWorkspace('tg-settings');
    const unknown = `${6_000_000_000 + randomInt(1_000_000_000)}:${randomBytes(27).toString('base64url')}`;
    const refused = await call(ws.owner, ws, 'PUT', '/integrations/telegram', { token: unknown });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });

    const bot = newBot();
    fake.failNext(bot.token, 'getMe', { error_code: 401, description: 'Unauthorized' });
    expect((await call(ws.owner, ws, 'PUT', '/integrations/telegram', { token: bot.token })).status).toBe(400);
    expect((await call(ws.owner, ws, 'PUT', '/integrations/telegram', { token: 'not-a-token' })).status).toBe(400);
    await configure(ws, bot);

    const other = await newWorkspace('tg-settings-other');
    // Another token of the same bot (BotFather revoked and reissued it).
    const sameBot = { token: `${bot.id}:${randomBytes(27).toString('base64url')}`, id: bot.id, username: bot.username };
    fake.registerBot(sameBot.token, { id: bot.id, username: bot.username });
    const taken = await call(other.owner, other, 'PUT', '/integrations/telegram', { token: sameBot.token });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('never returns the token, and reads it only when the leader starts the bot', async () => {
    const ws = await newWorkspace('tg-token');
    const bot = await configure(ws);
    const secret = bot.token.split(':')[1]!;
    const res = await call(ws.owner, ws, 'GET', '/integrations/telegram');
    const raw = await res.text();
    expect(raw).not.toContain(secret);
    expect(JSON.parse(raw) as TelegramIntegration).toMatchObject({
      configured: true,
      botId: String(bot.id),
      botUsername: bot.username,
      tokenLast4: bot.token.slice(-4),
      status: 'ok',
      lastError: null,
      lastErrorCode: null,
    });
    // Sweeps keep going; the token is not read again while the bot is unchanged.
    await afterSweeps();
    expect(await audits(ws, 'secret.read')).toEqual([{ action: 'secret.read', actor_type: 'system', actor_id: 'telegram', target: 'secret:telegram.bot', metadata: expect.anything() }]);
  });

  it('refuses an operator with an audited 403', async () => {
    const ws = await newWorkspace('tg-operator');
    const operator = await addMember(ws, 'tg-operator-member', 'operator');
    const bot = newBot();
    expect((await call(operator, ws, 'PUT', '/integrations/telegram', { token: bot.token })).status).toBe(403);
    expect((await call(operator, ws, 'DELETE', '/integrations/telegram')).status).toBe(403);
    expect((await call(operator, ws, 'GET', '/integrations/telegram')).status).toBe(403);
    const denied = await audits(ws, 'telegram.configure_denied');
    expect(denied).toHaveLength(2);
    expect(denied[0]).toMatchObject({ actor_id: operator.userId, metadata: { reason: 'role' } });
  });

  it('drops the links when the bot changes, and the secret with the bot when it is removed', async () => {
    const ws = await newWorkspace('tg-replace');
    const first = await configure(ws);
    await link(ws, first, ws.owner);
    expect(await linksOf(ws)).toHaveLength(1);

    const second = await configure(ws);
    expect(await linksOf(ws)).toEqual([]);
    // The old bot stops: its poll is not answered any more.
    await until(() => !fake.polls(first.token).open);
    const { rows: configured } = await su.query(`select action, metadata from audit_log where workspace_id = $1 and action = 'telegram.bot_configured' order by at`, [ws.id]);
    expect(configured.map((row) => (row as { metadata: { replaced: boolean } }).metadata.replaced)).toEqual([false, true]);

    await link(ws, second, ws.owner);
    expect((await call(ws.owner, ws, 'DELETE', '/integrations/telegram')).status).toBe(204);
    expect(await linksOf(ws)).toEqual([]);
    const { rows: secrets } = await su.query(`select 1 from secrets where workspace_id = $1 and name = 'telegram.bot'`, [ws.id]);
    expect(secrets).toEqual([]);
    expect(await call(ws.owner, ws, 'GET', '/integrations/telegram').then((r) => r.json())).toMatchObject({ configured: false, tokenLast4: null });
    await until(() => !fake.polls(second.token).open);
    // Without a bot, no code can be made.
    expect((await call(ws.owner, ws, 'POST', '/me/links/codes', { channel: 'telegram' })).status).toBe(400);
  });
  it('stops the bot of a deleted workspace without waiting for the sweep', async () => {
    const ws = await newWorkspace('tg-deleted');
    const bot = await configure(ws);
    await until(() => fake.polls(bot.token).open);
    const deleted = await ws.owner.browser.post(`/api/w/${ws.id}/delete`, { name: 'tg-deleted' });
    expect(deleted.status).toBe(204);
    await until(() => !fake.polls(bot.token).open);
  });
});

describe('telegram link codes', () => {
  it('links once: a used, expired, foreign or concurrent second use fails', async () => {
    const ws = await newWorkspace('tg-codes');
    const bot = await configure(ws);
    const operator = await addMember(ws, 'tg-codes-operator', 'operator');

    const code = await linkCode(ws, ws.owner);
    const [first, second] = [newChat(), newChat()];
    const before = fake.sent(bot.token).length;
    say(bot, first, `/start ${code.code}`);
    say(bot, second, `/link ${code.code.toLowerCase()}`);
    const answers = await until(() => {
      const found = fake
        .sent(bot.token)
        .slice(before)
        .filter((c) => c.method === 'sendMessage' && (sameChat(c.body, first) || sameChat(c.body, second)) && !hasKeyboard(c));
      return found.length >= 2 ? found.map((c) => String(c.body.text)) : undefined;
    });
    expect(answers.filter((text) => text.startsWith('Linked to'))).toHaveLength(1);
    expect(answers.filter((text) => text === MESSAGES.invalidCode)).toHaveLength(1);
    expect(await linksOf(ws)).toHaveLength(1);
    expect(await ask(bot, newChat(), `/link ${code.code}`)).toBe(MESSAGES.invalidCode);

    const expired = await linkCode(ws, operator);
    await su.query(`update member_link_codes set expires_at = now() - interval '1 second' where workspace_id = $1 and used_at is null`, [ws.id]);
    expect(await ask(bot, newChat(), `/link ${expired.code}`)).toBe(MESSAGES.invalidCode);

    // A code of another workspace, sent to this workspace's bot.
    const other = await newWorkspace('tg-codes-other');
    await configure(other);
    const foreign = await linkCode(other, other.owner);
    expect(await ask(bot, newChat(), `/start ${foreign.code}`)).toBe(MESSAGES.invalidCode);
    expect(await linksOf(other)).toEqual([]);

    const failed = await audits(ws, 'member.link_failed');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]).toMatchObject({ actor_type: 'system', actor_id: 'telegram', metadata: { channel: 'telegram' } });
    expect(await ask(bot, newChat(), '/start')).toBe(MESSAGES.startWithoutCode);
    const chatty = newChat();
    expect(await ask(bot, chatty, 'hello')).toBe(MESSAGES.help);
    // More chatter or commands without a code within the minute get no answer; a code still does.
    say(bot, chatty, 'hello again');
    say(bot, chatty, '/start');
    say(bot, chatty, '/unlink');
    expect(await ask(bot, chatty, '/link ZZZZZZZZ')).toBe(MESSAGES.invalidCode);
  });

  it('stops checking codes after five wrong ones from a chat', async () => {
    const ws = await newWorkspace('tg-attempts');
    const bot = await configure(ws);
    const chat = newChat();
    // A malformed code guesses nothing: it is refused without counting as an attempt.
    expect(await ask(bot, chat, '/link nope')).toBe(MESSAGES.invalidCode);
    // Within the minute, more of them get no answer at all.
    say(bot, chat, '/link nope');
    say(bot, chat, '/link nope');
    for (let i = 0; i < 5; i++) expect(await ask(bot, chat, '/link ZZZZZZZZ')).toBe(MESSAGES.invalidCode);
    // Even a valid code: the chat is refused before any lookup.
    const code = await linkCode(ws, ws.owner);
    expect(await ask(bot, chat, `/link ${code.code}`)).toBe(MESSAGES.tooManyAttempts);
    expect(await linksOf(ws)).toEqual([]);
    // One audit a minute per chat, whatever the number of attempts.
    expect(await audits(ws, 'member.link_failed')).toHaveLength(1);
    // Another chat is not held back.
    expect(await ask(bot, newChat(), `/link ${code.code}`)).toMatch(/^Linked to /);
  });

  it('serves private chats only', async () => {
    const ws = await newWorkspace('tg-group');
    const bot = await configure(ws);
    const code = await linkCode(ws, ws.owner);
    const group = -100_000_000 - randomInt(1_000_000);
    const before = fake.sent(bot.token).length;
    fake.pushUpdate(bot.token, {
      message: {
        message_id: nextMessageId++,
        date: Math.floor(Date.now() / 1000),
        chat: { id: group, type: 'group', title: 'Team' },
        from: { id: newChat(), is_bot: false, first_name: 'someone' },
        text: `/link ${code.code}`,
      },
    });
    expect(await reply(bot, group, before)).toBe(MESSAGES.privateOnly);
    expect(await linksOf(ws)).toEqual([]);
  });
});

describe('telegram cards', () => {
  it('sends a drafted lead to the linked approvers only, and strips the buttons once it is decided on the web', async () => {
    const ws = await newWorkspace('tg-cards');
    const bot = await configure(ws);
    await createAccount(ws, 'shop-page');
    const viewer = await addMember(ws, 'tg-cards-viewer', 'viewer');
    const ownerChat = await link(ws, bot, ws.owner);
    const viewerChat = await linkDirectly(ws, viewer);
    const before = await lastSignalId(systemPool);
    const lead = await seedLead(ws);

    const card = await waitCard(bot, ownerChat, lead.draft);
    // The test hub's origin is http: the web link is in the text, Telegram refuses such URL buttons.
    expect(buttonTexts(card)).toEqual(['Approve · @shop-page', 'Skip', 'Edit']);
    expect(card.text).toContain(`Open on web: ${hub.config.BETTER_AUTH_URL}/w/${ws.id}/leads/${lead.id}`);

    const decided = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version });
    expect(decided.status).toBe(200);
    const done = await waitCard(bot, ownerChat, lead.draft, (c) => c.keyboard === null);
    expect(done.text).toContain('Skipped');
    expect(fake.sent(bot.token).filter((c) => sameChat(c.body, viewerChat))).toEqual([]);
    // Only the first send of the card is a lead notice; the edit that strips the buttons is not.
    const notices = (await signalsAfter(systemPool, before, 'notice')).filter((s) => s.workspace_id === ws.id);
    expect(notices.map((s) => s.payload)).toEqual([{ workspaceId: ws.id, via: 'telegram' }]);

    // A settled card stays while it counts towards the chat's hourly limit, then its row goes.
    const cardRows = async () => (await su.query(`select id from approval_cards where workspace_id = $1 and kind = 'card'`, [ws.id])).rows;
    await afterSyncs(ws);
    expect(await cardRows()).toHaveLength(1);
    await su.query(`update approval_cards set created_at = now() - interval '61 minutes' where workspace_id = $1`, [ws.id]);
    await until(async () => (await cardRows()).length === 0);
  });

  it('takes the buttons off the other members’ cards when a lead is claimed', async () => {
    const ws = await newWorkspace('tg-claim');
    const bot = await configure(ws);
    const first = await addMember(ws, 'tg-claim-first', 'operator');
    const second = await addMember(ws, 'tg-claim-second', 'operator');
    const firstChat = await link(ws, bot, first);
    const secondChat = await link(ws, bot, second);
    const lead = await seedLead(ws);
    await waitCard(bot, firstChat, lead.draft);
    expect(buttonTexts(await waitCard(bot, secondChat, lead.draft))).toEqual(['Skip', 'Edit']);

    expect((await call(first, ws, 'POST', `/leads/${lead.id}/claim`, { version: lead.version })).status).toBe(200);
    const held = await waitCard(bot, secondChat, lead.draft, (c) => c.keyboard === null);
    expect(held.text).toContain('Held by');
    // The member holding it keeps the buttons.
    expect(buttonTexts(await waitCard(bot, firstChat, lead.draft, (c) => c.text.includes('Held by')))).toEqual(['Skip', 'Edit']);
  });

  it('sends at most ten cards a sync and twenty an hour to a chat', async () => {
    const ws = await newWorkspace('tg-limit');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    for (let i = 0; i < 25; i++) await seedLead(ws);
    const cards = () => fake.sent(bot.token).filter((c) => c.method === 'sendMessage' && sameChat(c.body, chat) && hasKeyboard(c)).length;
    await until(() => cards() >= 20, 10_000);
    await afterSyncs(ws);
    expect(cards()).toBe(20);
    const { rows } = await su.query(`select count(*)::int as n from approval_cards where workspace_id = $1 and kind = 'card'`, [ws.id]);
    expect(rows[0]).toEqual({ n: 20 });
  });

  it('marks the link blocked on 403 and sends again once the user writes', async () => {
    const ws = await newWorkspace('tg-blocked');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    fake.failNext(bot.token, 'sendMessage', { error_code: 403, description: 'Forbidden: bot was blocked by the user' });
    const lead = await seedLead(ws);
    await until(async () => (await linksOf(ws))[0]?.blocked_at);
    await afterSyncs(ws);
    expect(cardIn(bot, chat, lead.draft)).toBeUndefined();

    expect(await ask(bot, chat, 'hello')).toBe(MESSAGES.help);
    expect((await linksOf(ws))[0]?.blocked_at).toBeNull();
    await waitCard(bot, chat, lead.draft);
  });

  it('a blocked chat and cards Telegram keeps refusing do not hold back new cards of other chats', async () => {
    const ws = await newWorkspace('tg-backlog');
    const bot = await configure(ws);
    const blockedChat = await linkDirectly(ws, await addMember(ws, 'tg-backlog-blocked', 'viewer'));
    const goneChat = await linkDirectly(ws, await addMember(ws, 'tg-backlog-gone', 'viewer'));
    await su.query(`update member_links set blocked_at = now() where workspace_id = $1 and chat_id = $2`, [ws.id, String(blockedChat)]);
    fake.forgetChat(bot.token, goneChat);
    // 120 old leads: the blocked chat shows an old version of each, the other chat never got them.
    const { rows: members } = await su.query<{ member_id: string; chat_id: string }>(`select member_id, chat_id from member_links where workspace_id = $1`, [ws.id]);
    const memberOf = (chat: number) => members.find((m) => m.chat_id === String(chat))!.member_id;
    await su.query(
      `with i as (
         insert into items (workspace_id, channel, native_id, url, author, text)
         select $1, 'facebook', 'backlog-' || g, 'https://example.test/backlog-' || g, 'Lan', 'Old post' from generate_series(1, 120) g returning id
       ), l as (
         insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at)
         select $1, id, 'drafted', 0.5, 'Old draft', 'fake-model', 'draft@v1', now() - interval '2 days' from i returning id, version
       )
       insert into approval_cards (workspace_id, lead_id, channel, chat_id, member_id, kind, message_id, rendered_version, created_at, updated_at)
       select $1, l.id, 'telegram', c.chat_id, c.member_id, 'card', c.message_id, l.version - c.behind, now() - interval '1 day', now() - interval '1 day'
       from l, (values ($2, $3::uuid, '1', 1), ($4, $5::uuid, null, 0)) as c(chat_id, member_id, message_id, behind)`,
      [ws.id, String(blockedChat), memberOf(blockedChat), String(goneChat), memberOf(goneChat)],
    );

    const ownerChat = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    // A sync already sending a batch of old cards finishes it first; the next one sends the new card
    // before any other. On a slow runner that batch takes more than the default wait, but far less
    // than the two minutes a reserved card left out of its sync would wait.
    await waitCard(bot, ownerChat, lead.draft, undefined, 30_000);
    expect(fake.sent(bot.token).filter((c) => sameChat(c.body, blockedChat))).toEqual([]);

    // Each refused card is tried once, then waits.
    const goneCards = async () =>
      (await su.query<{ attempts: number; waiting: boolean; failed: boolean }>(
        `select attempts, retry_at > now() as waiting, failed_at is not null as failed from approval_cards where workspace_id = $1 and chat_id = $2`,
        [ws.id, String(goneChat)],
      )).rows;
    // 120 sends, one at a time: a slow runner needs more than the default wait.
    await until(async () => (await goneCards()).every((card) => card.attempts === 1 && card.waiting), 30_000);
    const tries = () => fake.sent(bot.token).filter((c) => sameChat(c.body, goneChat)).length;
    const tried = tries();
    expect(tried).toBe(120);
    await afterSyncs(ws);
    expect(tries()).toBe(tried);

    // A card refused at its fifth try is given up for good.
    await su.query(`update approval_cards set attempts = 4, retry_at = now() where workspace_id = $1 and chat_id = $2`, [ws.id, String(goneChat)]);
    await until(async () => (await goneCards()).every((card) => card.failed));
    expect(tries()).toBe(tried + 120);
    await su.query(`update approval_cards set retry_at = null where workspace_id = $1 and chat_id = $2`, [ws.id, String(goneChat)]);
    await afterSyncs(ws);
    expect(tries()).toBe(tried + 120);
    expect(fake.sent(bot.token).filter((c) => sameChat(c.body, blockedChat))).toEqual([]);
  });

  it('waits out a 429 and sends the card', async () => {
    const ws = await newWorkspace('tg-flood');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    fake.failNext(bot.token, 'sendMessage', { error_code: 429, description: 'Too Many Requests: retry after 1', retry_after: 1 });
    const lead = await seedLead(ws);
    await waitCard(bot, chat, lead.draft, undefined, 8000);
    const attempts = fake.sent(bot.token).filter((c) => c.method === 'sendMessage' && String(c.body.text).includes(lead.draft));
    expect(attempts.map((c) => c.result !== undefined)).toEqual([false, true]);
  });

  it('stops the bot on 401 and keeps the token out of the recorded error', async () => {
    const ws = await newWorkspace('tg-unauthorized');
    const bot = await configure(ws);
    await link(ws, bot, ws.owner);
    fake.failNext(bot.token, 'sendMessage', { error_code: 401, description: `Unauthorized: invalid token ${bot.token}` });
    await seedLead(ws);
    const integration = await until(async () => {
      const current = (await call(ws.owner, ws, 'GET', '/integrations/telegram').then((r) => r.json())) as TelegramIntegration;
      return current.status === 'unauthorized' ? current : undefined;
    });
    expect(integration.lastError).toBeTruthy();
    expect(integration.lastErrorCode).toBe('NEED_SETUP');
    expect(integration.lastError).not.toContain(bot.token.split(':')[1]!);
    await until(() => !fake.polls(bot.token).open);
    const polled = fake.polls(bot.token).calls;
    await afterSweeps();
    expect(fake.polls(bot.token).calls).toBe(polled);
    expect(bots().workspaces).not.toContain(ws.id);
    // A bot that cannot run cannot link anyone: no code is handed out.
    const code = await call(ws.owner, ws, 'POST', '/me/links/codes', { channel: 'telegram' });
    expect(code.status).toBe(409);
    expect(await code.json()).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('reports a second poll of the bot as a conflict, polls again after a while, and clears it once the poll holds', async () => {
    const ws = await newWorkspace('tg-conflict');
    const bot = await configure(ws);
    const integration = async () => (await call(ws.owner, ws, 'GET', '/integrations/telegram').then((r) => r.json())) as TelegramIntegration;
    const status = async () => (await integration()).status;
    fake.failNext(bot.token, 'getUpdates', { error_code: 409, description: 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running' });
    const conflicted = await until(async () => {
      const current = await integration();
      return current.status === 'conflict' ? current : undefined;
    });
    expect(conflicted).toMatchObject({ lastErrorCode: 'CONFLICT', lastError: expect.stringContaining('409') });
    const polled = fake.polls(bot.token).calls;
    await until(() => fake.polls(bot.token).calls > polled && fake.polls(bot.token).open);
    // Polling again is not proof the other poll is gone: the status stays a conflict for a while.
    expect(await status()).toBe('conflict');
    await until(async () => (await status()) === 'ok');
    expect(await integration()).toMatchObject({ lastError: null, lastErrorCode: null });
    expect(bots().workspaces).toContain(ws.id);
    expect(await ask(bot, newChat(), 'hello')).toBe(MESSAGES.help);
  });
});

describe('telegram buttons', () => {
  it('approves with the account on the button', async () => {
    const ws = await newWorkspace('tg-approve');
    const bot = await configure(ws);
    const accountId = await createAccount(ws, 'shop-page');
    const chat = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, chat, lead.draft);

    expect(await press(bot, chat, card.messageId, button(card, 'Approve · @shop-page'))).toEqual({ text: MESSAGES.approved, alert: false });
    expect(await leadRow(lead.id)).toMatchObject({ status: 'approved', assignee_member_id: ws.owner.memberId });
    const done = await waitCard(bot, chat, lead.draft, (c) => c.keyboard === null);
    expect(done.text).toContain('Approved');
    const [approved] = await audits(ws, 'lead.approved');
    expect(approved).toMatchObject({ actor_id: ws.owner.userId, metadata: { accountId, channel: 'telegram' } });

    // The old button again: the lead moved on.
    expect((await press(bot, chat, card.messageId, button(card, 'Skip'))).text).toBe(MESSAGES.outOfDate);
  });

  it('refuses an approve button of a draft an assistant made too long for the card', async () => {
    const ws = await newWorkspace('tg-assistant');
    const bot = await configure(ws);
    await createAccount(ws, 'shop-page');
    const chat = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, chat, lead.draft);
    // Same version: the button's signature and version still hold, only the draft is not what the card showed.
    await su.query('update leads set draft_text = $2, draft_needs_review = true where id = $1', [lead.id, 'x'.repeat(4000)]);
    expect(await press(bot, chat, card.messageId, button(card, 'Approve · @shop-page'))).toEqual({ text: MESSAGES.approveOnWeb, alert: true });
    expect((await leadRow(lead.id)).status).toBe('drafted');
  });

  it('refuses a forged button, an unlinked chat, a viewer and a foreign account, each audited, the lead untouched', async () => {
    const ws = await newWorkspace('tg-refusals');
    const bot = await configure(ws);
    const ownerAccount = await createAccount(ws, 'owner-page');
    const operator = await addMember(ws, 'tg-refusals-operator', 'operator');
    const viewer = await addMember(ws, 'tg-refusals-viewer', 'viewer');
    const ownerChat = await link(ws, bot, ws.owner);
    const operatorChat = await link(ws, bot, operator);
    const viewerChat = await linkDirectly(ws, viewer);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, ownerChat, lead.draft);

    const genuine = Buffer.from(button(card, 'Skip'), 'base64url');
    genuine[genuine.length - 1] = genuine[genuine.length - 1]! ^ 0x01;
    expect(await press(bot, ownerChat, card.messageId, genuine.toString('base64url'))).toEqual({ text: MESSAGES.invalidButton, alert: true });
    // A genuine button of another chat.
    expect((await press(bot, operatorChat, card.messageId, button(card, 'Skip'))).text).toBe(MESSAGES.invalidButton);

    const stranger = newChat();
    expect((await press(bot, stranger, 1, sign(ws, bot, stranger, { action: 'skip', leadId: lead.id, version: lead.version }))).text).toBe(MESSAGES.notLinked);
    const viewerApprove = sign(ws, bot, viewerChat, { action: 'approve', leadId: lead.id, version: lead.version, accountId: ownerAccount });
    expect((await press(bot, viewerChat, 1, viewerApprove)).text).toBe(MESSAGES.role);
    const operatorApprove = sign(ws, bot, operatorChat, { action: 'approve', leadId: lead.id, version: lead.version, accountId: ownerAccount });
    expect(await press(bot, operatorChat, 1, operatorApprove)).toEqual({ text: MESSAGES.forbidden, alert: true });

    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version, assignee_member_id: null });
    const denied = await audits(ws, 'lead.decide_denied');
    expect(denied.map((row) => row.metadata.reason)).toEqual(['signature', 'signature', 'unlinked', 'role', 'account']);
    expect(denied[0]).toMatchObject({ actor_type: 'system', actor_id: 'telegram', metadata: { channel: 'telegram', chatId: String(ownerChat) } });
    expect(denied[3]).toMatchObject({ actor_id: viewer.userId, target: lead.id });
    expect(denied[4]).toMatchObject({ actor_id: operator.userId, metadata: { accountId: ownerAccount, channel: 'telegram' } });
  });

  it('edits the draft through a forced reply, and refuses a reply to a stale prompt', async () => {
    const ws = await newWorkspace('tg-edit');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, chat, lead.draft);

    const promptOf = async (from: Card) => {
      const after = fake.sent(bot.token).length;
      expect(await press(bot, chat, from.messageId, button(from, 'Edit'))).toEqual({ text: MESSAGES.editPromptSent, alert: false });
      const prompt = await until(() =>
        fake
          .sent(bot.token)
          .slice(after)
          .find((c) => c.method === 'sendMessage' && sameChat(c.body, chat) && (c.body.reply_markup as { force_reply?: boolean } | undefined)?.force_reply === true),
      );
      return messageIdOf(prompt);
    };

    const prompt = await promptOf(card);
    expect(await ask(bot, chat, 'A better draft', prompt)).toBe(MESSAGES.draftUpdated);
    expect(await leadRow(lead.id)).toMatchObject({ draft_text: 'A better draft', version: lead.version + 1 });
    expect(await audits(ws, 'lead.draft_edited')).toEqual([expect.objectContaining({ actor_id: ws.owner.userId, metadata: expect.objectContaining({ channel: 'telegram' }) })]);
    // The prompt is used up.
    expect(await ask(bot, chat, 'Again', prompt)).toBe(MESSAGES.promptExpired);

    const refreshed = await until(() => {
      const current = findCardByMessage(bot, chat, card.messageId);
      return current?.text.includes('A better draft') && current.keyboard ? current : undefined;
    });
    const stale = await promptOf(refreshed);
    expect((await call(ws.owner, ws, 'PATCH', `/leads/${lead.id}/draft`, { version: lead.version + 1, text: 'Changed on the web' })).status).toBe(200);
    expect(await ask(bot, chat, 'Too late', stale)).toBe(MESSAGES.editConflict);
    expect(await leadRow(lead.id)).toMatchObject({ draft_text: 'Changed on the web' });
  });
});

/** The card with this message id as shown now (its text may no longer contain the first draft). */
function findCardByMessage(bot: Bot, chat: number, messageId: number): Card | undefined {
  let card: Card | undefined;
  for (const c of fake.sent(bot.token)) {
    if (c.result === undefined || !sameChat(c.body, chat) || messageIdOf(c) !== messageId) continue;
    if (c.method === 'sendMessage' || c.method === 'editMessageText') card = { messageId, text: String(c.body.text), keyboard: keyboardOf(c) };
    if (c.method === 'editMessageReplyMarkup' && card) card = { ...card, keyboard: keyboardOf(c) };
  }
  return card;
}

describe('telegram membership', () => {
  it('a removed member loses the link, the card says so, and an old button is refused', async () => {
    const ws = await newWorkspace('tg-removed');
    const bot = await configure(ws);
    const operator = await addMember(ws, 'tg-removed-operator', 'operator');
    const chat = await link(ws, bot, operator);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, chat, lead.draft);

    const removed = await ws.owner.browser.post('/api/auth/organization/remove-member', { memberIdOrEmail: operator.memberId, organizationId: ws.id });
    expect(removed.status).toBe(200);
    expect(await linksOf(ws)).toEqual([]);
    const revoked = await until(() => {
      const current = findCardByMessage(bot, chat, card.messageId);
      return current?.text.includes('This link was removed.') ? current : undefined;
    });
    expect(revoked.keyboard).toBeNull();

    expect((await press(bot, chat, card.messageId, button(card, 'Skip'))).text).toBe(MESSAGES.notLinked);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
    expect((await audits(ws, 'lead.decide_denied')).map((row) => row.metadata.reason)).toEqual(['unlinked']);
  });

  it('/unlink removes the link of the chat', async () => {
    const ws = await newWorkspace('tg-unlink');
    const bot = await configure(ws);
    const chat = await link(ws, bot, ws.owner);
    expect(await ask(bot, chat, '/unlink')).toBe(MESSAGES.unlinked);
    expect(await linksOf(ws)).toEqual([]);
    // Commands without a code count towards the chat's one a minute: another chat asks instead.
    expect(await ask(bot, newChat(), '/unlink')).toBe(MESSAGES.notLinked);
  });
});

describe('telegram leader', () => {
  it('only one hub polls a bot, and another takes over within five seconds of the leader closing', async () => {
    const ws = await newWorkspace('tg-leader');
    const bot = await configure(ws);
    const standby = await startTestHub({
      env: { HUB_TELEGRAM_API_ROOT: fake.url, HUB_KEK: hub.config.HUB_KEK.toString('base64') },
      telegram: TELEGRAM,
    });
    const standbyBots = standby.app.get(TelegramBots, { strict: false });
    try {
      // The standby tried the lock a few times, and was refused each time.
      await until(() => standbyBots.progress.lockAttempts >= 3);
      expect(standbyBots.leading).toBe(false);
      expect(fake.polls(bot.token).conflicts).toBe(0);

      const leader = hub;
      await leader.close();
      const closedAt = Date.now();
      hub = standby;
      await until(() => standbyBots.workspaces.includes(ws.id) && fake.polls(bot.token).open, 5000);
      expect(Date.now() - closedAt).toBeLessThanOrEqual(5000);
      expect(fake.polls(bot.token).conflicts).toBe(0);
      // The new leader answers.
      expect(await ask(bot, newChat(), 'hello')).toBe(MESSAGES.help);
    } finally {
      if (hub !== standby) await standby.close();
    }
  });

  it('stops every bot soon after its lock connection stops answering, and leads again once it is gone', async () => {
    const ws = await newWorkspace('tg-blackhole');
    const bot = await configure(ws);
    const proxy = await startBlackHoleProxy(inject('appUrl'));
    const proxied = await startTestHub({
      env: { HUB_TELEGRAM_API_ROOT: fake.url, HUB_KEK: hub.config.HUB_KEK.toString('base64') },
      telegram: { ...TELEGRAM, lockUrl: proxy.url, pingMs: 200, lockTimeoutMs: 500 },
    });
    const proxiedBots = proxied.app.get(TelegramBots, { strict: false });
    try {
      const leader = hub;
      await leader.close();
      hub = proxied;
      await until(() => proxiedBots.workspaces.includes(ws.id) && fake.polls(bot.token).open, 5000);

      // The network to the database goes silent: no error, no end, the server keeps the session.
      proxy.freeze();
      const frozenAt = Date.now();
      await until(() => !proxiedBots.leading && proxiedBots.workspaces.length === 0 && !fake.polls(bot.token).open, 5000);
      // Ping period + query timeout + the bots' stop, well under the server's own keepalive.
      expect(Date.now() - frozenAt).toBeLessThan(4000);

      // The connection dies for good: the server drops the session and its lock, the hub leads again.
      proxy.thaw();
      await until(() => proxiedBots.leading && proxiedBots.workspaces.includes(ws.id) && fake.polls(bot.token).open, 10_000);
      expect(fake.polls(bot.token).conflicts).toBe(0);
    } finally {
      if (hub !== proxied) await proxied.close();
      await proxy.close();
    }
  });
});

interface BlackHoleProxy {
  /** `target` with the proxy as host. */
  url: string;
  /** Bytes stop flowing either way; connections stay open (new ones too). */
  freeze(): void;
  /** Cuts every connection (the server sees them close) and forwards again. */
  thaw(): void;
  close(): Promise<void>;
}

/** A TCP proxy to the database whose network can go silent, as in a failover or a dead link. */
async function startBlackHoleProxy(target: string): Promise<BlackHoleProxy> {
  const upstreamUrl = new URL(target);
  const sockets = new Set<net.Socket>();
  let frozen = false;
  const track = (socket: net.Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  };
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(upstreamUrl.port), upstreamUrl.hostname);
    track(client);
    track(upstream);
    client.on('data', (chunk) => {
      if (!frozen) upstream.write(chunk);
    });
    upstream.on('data', (chunk) => {
      if (!frozen) client.write(chunk);
    });
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as net.AddressInfo;
  const url = new URL(target);
  url.hostname = '127.0.0.1';
  url.port = String(address.port);
  return {
    url: url.toString(),
    freeze: () => {
      frozen = true;
    },
    thaw: () => {
      for (const socket of sockets) socket.destroy();
      frozen = false;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
