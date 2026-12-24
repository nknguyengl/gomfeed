import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { DiscordIntegration, LinkCode, MemberLinkList } from '@gomfeed/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { ACTION_MESSAGES } from '../../src/modules/approval/adapters/chat/approval-actions.ts';
import { encodeScoped, scopedKey, type CallbackPayload } from '../../src/modules/approval/adapters/chat/callback-codec.ts';
import { DiscordBots } from '../../src/modules/approval/adapters/discord/discord-bots.ts';
import { DISCORD_MESSAGES } from '../../src/modules/approval/adapters/discord/discord-interactions.ts';
import { startFakeDiscord, type FakeDiscord, type SentCall } from '../fake-discord-api.ts';
import { lastSignalId, signalsAfter } from './helpers.ts';
import { createWorkspace, signUp, startTestHub, type SignedUp, type TestHub } from './hub-client.ts';

let fake: FakeDiscord;
let hub: TestHub;
/** Superuser: sets up rows the tests need (posts, leads, agents, links) without going through RLS. */
let su: pg.Pool;
/** hub_system, which reads the signal log. */
let systemPool: pg.Pool;
/** Only this file runs Discord bots, under its own lock key, so no other test file's hub leads them. */
const LOCK_KEY = `discord-test-${randomUUID()}`;
const DISCORD = { lockKey: LOCK_KEY, retryMs: 200, sweepMs: 500, restartMs: 300 };
/** Every bot of the file: the last test checks every first answer they gave. */
const allBots: Bot[] = [];

type Member = SignedUp & { memberId: string };

interface Workspace {
  id: string;
  owner: Member;
}

interface Bot {
  token: string;
  applicationId: string;
  userId: string;
  username: string;
  guildId: string;
  guildName: string;
}

interface User {
  id: string;
  username: string;
  global_name: string;
}

const snowflake = () => (100_000_000_000_000_000n + BigInt(randomInt(1, 2 ** 47)) * 1000n + BigInt(randomInt(1000))).toString();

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
async function seedLead(ws: Workspace, draftText?: string): Promise<{ id: string; version: number; draft: string }> {
  const nativeId = randomUUID();
  const { rows: items } = await su.query<{ id: string }>(
    `insert into items (workspace_id, channel, native_id, url, author, text) values ($1, 'facebook', $2, $3, 'Lan', 'Cần làm app') returning id`,
    [ws.id, nativeId, `https://example.test/${nativeId}`],
  );
  const draft = draftText ?? `Draft ${nativeId.slice(0, 8)}`;
  const { rows } = await su.query<{ id: string; version: number }>(
    `insert into leads (workspace_id, item_id, status, score, draft_text, draft_model, draft_prompt_version, drafted_at)
     values ($1, $2, 'drafted', 0.8, $3, 'fake-model', 'draft@v1', now()) returning id, version`,
    [ws.id, items[0]!.id, draft],
  );
  return { ...rows[0]!, draft };
}

async function leadRow(id: string) {
  const { rows } = await su.query<{ status: string; version: number; draft_text: string | null }>('select status, version, draft_text from leads where id = $1', [id]);
  return rows[0]!;
}

async function audits(ws: Workspace, like: string) {
  const { rows } = await su.query<{ action: string; actor_type: string; actor_id: string | null; metadata: Record<string, unknown> }>(
    `select action, actor_type, actor_id, metadata from audit_log where workspace_id = $1 and action like $2 order by at, id`,
    [ws.id, like],
  );
  return rows;
}

async function botRow(ws: Workspace) {
  const { rows } = await su.query<{ status: string; guild_name: string | null; last_error: string | null; last_error_code: string | null; updated_at: Date }>(
    'select status, guild_name, last_error, last_error_code, updated_at from discord_bots where workspace_id = $1',
    [ws.id],
  );
  return rows[0];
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

const bots = () => hub.app.get(DiscordBots, { strict: false });

/** Returns once a card sync of the workspace's bot started after the call has finished. */
async function afterSyncs(ws: Workspace): Promise<void> {
  const target = bots().syncsOf(ws.id) + 2;
  await until(() => bots().syncsOf(ws.id) >= target, 10_000);
}

/** A bot known to the fake, in its own guild unless `inGuild` is false; its token has the portal's shape. */
function newBot(inGuild = true): Bot {
  const userId = snowflake();
  const bot: Bot = {
    token: `${Buffer.from(userId).toString('base64url')}.${randomBytes(4).toString('base64url')}.${randomBytes(27).toString('base64url')}`,
    applicationId: userId,
    userId,
    username: `bot${userId.slice(-6)}`,
    guildId: snowflake(),
    guildName: `Server ${userId.slice(-4)}`,
  };
  fake.registerBot({ ...bot, guilds: inGuild ? [{ id: bot.guildId, name: bot.guildName }] : [] });
  allBots.push(bot);
  return bot;
}

const commandsPath = (bot: Bot) => `/applications/${bot.applicationId}/guilds/${bot.guildId}/commands`;

/** Connects a bot to the workspace and waits until its gateway session runs and its guild has the commands. */
async function configure(ws: Workspace, bot = newBot()): Promise<Bot> {
  const before = fake.sent(bot.token).filter((c) => c.path === commandsPath(bot)).length;
  const res = await call(ws.owner, ws, 'PUT', '/integrations/discord', { token: bot.token, guildId: bot.guildId });
  if (res.status !== 200) throw new Error(`PUT integrations/discord → ${res.status}: ${await res.text()}`);
  await until(() => fake.sessions(bot.token).open === 1 && fake.sent(bot.token).filter((c) => c.path === commandsPath(bot)).length > before);
  return bot;
}

let userCount = 0;
function newUser(): User {
  const n = ++userCount;
  return { id: snowflake(), username: `member${n}`, global_name: `Member ${n}` };
}

interface Pushed {
  id: string;
  token: string;
  /** The first answer: Discord's 3 s clock stops here. */
  callback: SentCall;
}

const callbackBody = (c: SentCall) => c.body as { type: number; data?: { content?: string; custom_id?: string; components?: unknown[] } };

async function interact(bot: Bot, interaction: Record<string, unknown>): Promise<Pushed> {
  const pushed = fake.pushInteraction(bot.token, interaction);
  const callback = await fake.waitFor(bot.token, (c) => c.path === `/interactions/${pushed.id}/${pushed.token}/callback`);
  expect(callback.ackMs).toBeLessThan(3000);
  return { ...pushed, callback };
}

const originalEdit = (bot: Bot, pushed: Pushed) =>
  fake.waitFor(bot.token, (c) => c.method === 'PATCH' && c.path === `/webhooks/${bot.applicationId}/${pushed.token}/messages/@original`);
const followUp = async (bot: Bot, pushed: Pushed) =>
  String(objectOf((await fake.waitFor(bot.token, (c) => c.method === 'POST' && c.path === `/webhooks/${bot.applicationId}/${pushed.token}`)).body).content);
const objectOf = (value: unknown) => (value ?? {}) as Record<string, unknown>;

/** A slash command in a guild (the bot's own unless `guildId`); returns what the bot answered. */
async function slash(bot: Bot, user: User, name: string, code?: string, guildId = bot.guildId): Promise<string> {
  const pushed = await interact(bot, {
    type: 2,
    guild_id: guildId,
    channel_id: snowflake(),
    member: { user, roles: [], joined_at: new Date().toISOString(), permissions: '0' },
    data: { id: snowflake(), name, type: 1, ...(code === undefined ? {} : { options: [{ name: 'code', type: 3, value: code }] }) },
  });
  const first = callbackBody(pushed.callback);
  if (first.type === 4) return String(first.data?.content);
  expect(first).toEqual({ type: 5, data: { flags: 64 } });
  return String(objectOf((await originalEdit(bot, pushed)).body).content);
}

async function linkCode(ws: Workspace, member: Member): Promise<LinkCode> {
  const res = await call(member, ws, 'POST', '/me/links/codes', { channel: 'discord' });
  if (res.status !== 201) throw new Error(`POST me/links/codes → ${res.status}: ${await res.text()}`);
  return (await res.json()) as LinkCode;
}

async function link(ws: Workspace, bot: Bot, member: Member, user = newUser()): Promise<User> {
  const code = await linkCode(ws, member);
  expect(code.deepLink).toBeNull();
  expect(await slash(bot, user, 'link', code.code)).toMatch(/^Linked to .+ as .+\. New leads to approve will show up here\.$/);
  return user;
}

async function linkDirectly(ws: Workspace, member: Member, user = newUser()): Promise<User> {
  await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id, display) values ($1, $2, 'discord', $3, 'direct')`, [ws.id, member.memberId, user.id]);
  return user;
}

const linksOf = async (ws: Workspace) =>
  (
    await su.query<{ member_id: string; channel: string; chat_id: string; blocked_at: Date | null }>(
      `select member_id, channel, chat_id, blocked_at from member_links where workspace_id = $1`,
      [ws.id],
    )
  ).rows;

/** The DM channel the bot opened with the user. */
const dmOf = (bot: Bot, user: User): string | undefined => {
  const opened = fake.sent(bot.token).find((c) => c.path === '/users/@me/channels' && objectOf(c.body).recipient_id === user.id && c.status === 200);
  return opened ? String(objectOf(opened.result).id) : undefined;
};

interface Button {
  type: 2;
  style: number;
  label: string;
  custom_id?: string;
  url?: string;
}

interface Card {
  messageId: string;
  channelId: string;
  title: string;
  description: string;
  footer: string | null;
  buttons: Button[];
}

function cardOf(messageId: string): Card | undefined {
  const message = fake.message(messageId);
  if (!message) return undefined;
  const embed = (message.embeds[0] ?? {}) as { title?: string; description?: string; footer?: { text: string } };
  const rows = message.components as { components?: Button[] }[];
  return {
    messageId,
    channelId: message.channel_id,
    title: embed.title ?? '',
    description: embed.description ?? '',
    footer: embed.footer?.text ?? null,
    buttons: rows.flatMap((row) => row.components ?? []),
  };
}

/** The card of the lead in the user's DMs as Discord shows it now. */
function cardIn(bot: Bot, user: User, draft: string): Card | undefined {
  const channel = dmOf(bot, user);
  if (!channel) return undefined;
  const sent = fake
    .sent(bot.token)
    .find((c) => c.method === 'POST' && c.path === `/channels/${channel}/messages` && c.status === 200 && JSON.stringify(objectOf(c.body).embeds).includes(draft));
  return sent ? cardOf(String(objectOf(sent.result).id)) : undefined;
}

const waitCard = (bot: Bot, user: User, draft: string, check: (card: Card) => boolean = () => true, ms?: number) =>
  until(() => {
    const card = cardIn(bot, user, draft);
    return card && check(card) ? card : undefined;
  }, ms);

const labels = (card: Card) => card.buttons.filter((b) => b.custom_id !== undefined).map((b) => b.label);
const button = (card: Card, label: string | RegExp): string => {
  const found = card.buttons.find((b) => (typeof label === 'string' ? b.label === label : label.test(b.label)));
  if (!found?.custom_id) throw new Error(`no "${String(label)}" button on the card: ${JSON.stringify(card.buttons)}`);
  return found.custom_id;
};

/** The user presses a button of a message in their DMs. */
const press = (bot: Bot, user: User, card: Pick<Card, 'messageId' | 'channelId'>, customId: string) =>
  interact(bot, {
    type: 3,
    channel_id: card.channelId,
    user,
    message: { id: card.messageId, channel_id: card.channelId },
    data: { custom_id: customId, component_type: 2 },
  });

/** The user sends the edit form. */
const submitForm = (bot: Bot, user: User, channelId: string, customId: string, draft: string) =>
  interact(bot, {
    type: 5,
    channel_id: channelId,
    user,
    data: { custom_id: customId, components: [{ type: 1, components: [{ type: 4, custom_id: 'draft', value: draft }] }] },
  });

/** The content of a refusal given as the first answer. */
const refusalOf = (pushed: Pushed) => {
  const body = callbackBody(pushed.callback);
  expect(body.type).toBe(4);
  return String(body.data?.content);
};

/** A button the hub would sign for this user and bot (to press one no card carried). */
const sign = (ws: Workspace, bot: Bot, user: User, payload: CallbackPayload) =>
  encodeScoped(scopedKey(hub.config.HUB_KEK, ws.id, 'discord-callback'), payload, { chatId: user.id, botId: bot.userId, ids: 'uint64' });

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

/** Holds an exclusive lock on the members' links (every press and sync reads them) until `release`. */
async function holdLinks(): Promise<{ release(): Promise<void> }> {
  const client = await su.connect();
  await client.query('begin');
  await client.query('lock table member_links in access exclusive mode');
  return {
    release: async () => {
      await client.query('rollback');
      client.release();
    },
  };
}

beforeAll(async () => {
  systemPool = new pg.Pool({ connectionString: inject('systemUrl'), max: 1 });
  su = new pg.Pool({ connectionString: inject('superUrl'), max: 4 });
  fake = await startFakeDiscord();
  hub = await startTestHub({ env: { HUB_DISCORD_API_ROOT: `${fake.url}/api` }, discord: DISCORD });
  await until(() => bots().leading);
});

afterAll(async () => {
  await hub?.close();
  await fake?.close();
  await su?.end();
  await systemPool?.end();
});

describe('discord integration settings', () => {
  it('rejects a token Discord refuses and a user token, and a bot already connected elsewhere', async () => {
    const ws = await newWorkspace('dc-settings');
    const unknown = `${randomBytes(18).toString('base64url')}.${randomBytes(4).toString('base64url')}.${randomBytes(27).toString('base64url')}`;
    const refused = await call(ws.owner, ws, 'PUT', '/integrations/discord', { token: unknown, guildId: snowflake() });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: { code: 'BAD_INPUT' } });
    expect((await call(ws.owner, ws, 'PUT', '/integrations/discord', { token: 'not-a-token', guildId: snowflake() })).status).toBe(400);
    expect((await call(ws.owner, ws, 'PUT', '/integrations/discord', { token: unknown, guildId: '12' })).status).toBe(400);

    const bot = newBot();
    fake.failNext(bot.token, { path: '/users/@me', status: 500, code: 0 });
    const down = await call(ws.owner, ws, 'PUT', '/integrations/discord', { token: bot.token, guildId: bot.guildId });
    expect(down.status).toBe(502);
    expect(await botRow(ws)).toBeUndefined();
    await configure(ws, bot);

    const other = await newWorkspace('dc-settings-other');
    // Another token of the same application (reset in the developer portal).
    const sameApp = { ...bot, token: `${Buffer.from(bot.userId).toString('base64url')}.${randomBytes(4).toString('base64url')}.${randomBytes(27).toString('base64url')}` };
    fake.registerBot({ ...sameApp, guilds: [{ id: bot.guildId, name: bot.guildName }] });
    const taken = await call(other.owner, other, 'PUT', '/integrations/discord', { token: sameApp.token, guildId: bot.guildId });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('never returns the token, and shows the server, its invite link and the last four characters', async () => {
    const ws = await newWorkspace('dc-token');
    const bot = await configure(ws);
    const res = await call(ws.owner, ws, 'GET', '/integrations/discord');
    const raw = await res.text();
    expect(raw).not.toContain(bot.token.split('.')[2]!);
    const integration = JSON.parse(raw) as DiscordIntegration;
    expect(integration).toMatchObject({
      configured: true,
      status: 'ok',
      botUsername: bot.username,
      applicationId: bot.applicationId,
      guildId: bot.guildId,
      guildName: bot.guildName,
      tokenLast4: bot.token.slice(-4),
      lastError: null,
      lastErrorCode: null,
    });
    const invite = new URL(integration.inviteUrl!);
    expect(invite.origin + invite.pathname).toBe('https://discord.com/oauth2/authorize');
    expect(Object.fromEntries(invite.searchParams)).toMatchObject({ client_id: bot.applicationId, guild_id: bot.guildId, permissions: '0', scope: 'bot applications.commands' });
    expect(await audits(ws, 'discord.%')).toEqual([
      expect.objectContaining({ action: 'discord.bot_configured', actor_id: ws.owner.userId, metadata: expect.objectContaining({ status: 'ok', replaced: false }) }),
    ]);
  });

  it('stores a bot not yet in its server as no_guild, then runs it once it joins', async () => {
    const ws = await newWorkspace('dc-no-guild');
    const bot = newBot(false);
    const res = await call(ws.owner, ws, 'PUT', '/integrations/discord', { token: bot.token, guildId: bot.guildId });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'no_guild', guildName: null, inviteUrl: expect.stringContaining(bot.applicationId) });
    await until(() => fake.sessions(bot.token).open === 1);

    // Members cannot get a code while the bot is outside the server.
    const links = (await (await call(ws.owner, ws, 'GET', '/me/links')).json()) as MemberLinkList;
    expect(links.discord).toEqual({ available: false, botUsername: bot.username, guildName: null });
    expect((await call(ws.owner, ws, 'POST', '/me/links/codes', { channel: 'discord' })).status).toBe(409);

    fake.addGuild(bot.token, { id: bot.guildId, name: bot.guildName });
    await until(async () => (await botRow(ws))?.status === 'ok');
    expect(await botRow(ws)).toMatchObject({ guild_name: bot.guildName });
    await until(() => fake.sent(bot.token).some((c) => c.method === 'PUT' && c.path === commandsPath(bot)));
    const after = (await (await call(ws.owner, ws, 'GET', '/me/links')).json()) as MemberLinkList;
    expect(after.discord).toEqual({ available: true, botUsername: bot.username, guildName: bot.guildName });
  });

  it('refuses an operator with an audited 403', async () => {
    const ws = await newWorkspace('dc-operator');
    const operator = await addMember(ws, 'dc-operator-op', 'operator');
    const bot = newBot();
    expect((await call(operator, ws, 'PUT', '/integrations/discord', { token: bot.token, guildId: bot.guildId })).status).toBe(403);
    expect((await call(operator, ws, 'GET', '/integrations/discord')).status).toBe(403);
    expect((await audits(ws, 'discord.configure_denied')).map((row) => row.actor_id)).toEqual([operator.userId]);
  });

  it('registers the commands only when the server lacks them', async () => {
    const ws = await newWorkspace('dc-commands');
    const bot = await configure(ws);
    const puts = () => fake.sent(bot.token).filter((c) => c.method === 'PUT' && c.path === commandsPath(bot));
    expect(puts()).toHaveLength(1);
    expect((puts()[0]!.body as { name: string }[]).map((c) => c.name).sort()).toEqual(['link', 'unlink']);
    // Saving again restarts the bot: it checks the commands again and leaves them.
    await configure(ws, bot);
    expect(fake.sessions(bot.token).identifies).toBe(2);
    expect(puts()).toHaveLength(1);
  });

  it('drops the Discord links and cards when the application changes, and leaves Telegram alone', async () => {
    const ws = await newWorkspace('dc-replace');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    await waitCard(bot, user, lead.draft);
    await su.query(`insert into member_links (workspace_id, member_id, channel, chat_id, display) values ($1, $2, 'telegram', '42', 'tg')`, [ws.id, ws.owner.memberId]);

    // Another server with the same bot keeps the links.
    const moved = { ...bot, guildId: snowflake(), guildName: 'Moved' };
    fake.registerBot({ ...bot, guilds: [{ id: bot.guildId, name: bot.guildName }, { id: moved.guildId, name: moved.guildName }] });
    await configure(ws, moved);
    expect((await linksOf(ws)).map((l) => l.channel).sort()).toEqual(['discord', 'telegram']);
    // The former server loses the commands.
    await fake.waitFor(bot.token, (c) => c.method === 'PUT' && c.path === commandsPath(bot) && Array.isArray(c.body) && c.body.length === 0);

    const next = await configure(ws);
    expect((await linksOf(ws)).map((l) => l.channel)).toEqual(['telegram']);
    const { rows } = await su.query(`select id from approval_cards where workspace_id = $1 and channel = 'discord'`, [ws.id]);
    expect(rows).toEqual([]);
    await until(() => fake.sessions(bot.token).open === 0 && fake.sessions(next.token).open === 1);
    const configured = await audits(ws, 'discord.bot_configured');
    expect(configured.map((row) => row.metadata.replaced)).toEqual([false, false, true]);

    expect((await call(ws.owner, ws, 'DELETE', '/integrations/discord')).status).toBe(204);
    expect(await botRow(ws)).toBeUndefined();
    await until(() => fake.sessions(next.token).open === 0);
    expect((await audits(ws, 'discord.bot_removed')).map((row) => row.metadata.applicationId)).toEqual([next.applicationId]);
  });
});

describe('discord link codes', () => {
  it('links once: a used code, another server and an unknown command are refused', async () => {
    const ws = await newWorkspace('dc-link');
    const bot = await configure(ws);
    const code = await linkCode(ws, ws.owner);
    const user = newUser();
    expect(await slash(bot, user, 'link', code.code, snowflake())).toBe(DISCORD_MESSAGES.ownServerOnly);
    expect(await linksOf(ws)).toEqual([]);
    expect(await slash(bot, user, 'link', code.code)).toMatch(/^Linked to /);
    expect(await linksOf(ws)).toEqual([expect.objectContaining({ channel: 'discord', chat_id: user.id, member_id: ws.owner.memberId })]);
    expect(await slash(bot, newUser(), 'link', code.code)).toBe(ACTION_MESSAGES.invalidCode);
    const chatty = newUser();
    expect(await slash(bot, chatty, 'ping')).toBe(DISCORD_MESSAGES.unknownCommand);
    // Commands without a well-formed code: one a minute per user.
    expect(await slash(bot, chatty, 'ping')).toBe(ACTION_MESSAGES.slowDown);
    expect(await slash(bot, user, 'ping')).toBe(ACTION_MESSAGES.slowDown);
    const { rows } = await su.query<{ display: string }>(`select display from member_links where workspace_id = $1`, [ws.id]);
    expect(rows[0]!.display).toBe(user.global_name);
  });

  it('refuses an expired code and stops checking after five wrong ones from a user', async () => {
    const ws = await newWorkspace('dc-attempts');
    const bot = await configure(ws);
    const expired = await linkCode(ws, ws.owner);
    await su.query(`update member_link_codes set expires_at = now() - interval '1 minute' where workspace_id = $1`, [ws.id]);
    const user = newUser();
    expect(await slash(bot, user, 'link', expired.code)).toBe(ACTION_MESSAGES.invalidCode);
    // A malformed code guesses nothing: it does not count.
    expect(await slash(bot, user, 'link', 'nope')).toBe(ACTION_MESSAGES.invalidCode);
    for (let i = 0; i < 4; i++) expect(await slash(bot, user, 'link', 'ZZZZZZZZ')).toBe(ACTION_MESSAGES.invalidCode);
    const code = await linkCode(ws, ws.owner);
    expect(await slash(bot, user, 'link', code.code)).toBe(ACTION_MESSAGES.tooManyAttempts);
    expect(await linksOf(ws)).toEqual([]);
    expect(await audits(ws, 'member.link_failed')).toEqual([expect.objectContaining({ metadata: { channel: 'discord', chatId: user.id } })]);
    expect(await slash(bot, newUser(), 'link', code.code)).toMatch(/^Linked to /);
  });

  it('/unlink removes the link of the user', async () => {
    const ws = await newWorkspace('dc-unlink');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    expect(await slash(bot, user, 'unlink')).toBe(ACTION_MESSAGES.unlinked);
    expect(await linksOf(ws)).toEqual([]);
    expect(await slash(bot, newUser(), 'unlink')).toBe(ACTION_MESSAGES.notLinked);
    expect(await slash(bot, user, 'unlink')).toBe(ACTION_MESSAGES.slowDown);
  });
});

describe('discord cards', () => {
  it('sends a drafted lead to the linked approvers only, and strips the buttons once it is decided on the web', async () => {
    const ws = await newWorkspace('dc-cards');
    const bot = await configure(ws);
    await createAccount(ws, 'shop-page');
    const viewer = await addMember(ws, 'dc-cards-viewer', 'viewer');
    const user = await link(ws, bot, ws.owner);
    const viewerUser = await linkDirectly(ws, viewer);
    const before = await lastSignalId(systemPool);
    const lead = await seedLead(ws);

    const card = await waitCard(bot, user, lead.draft);
    expect(labels(card)).toEqual(['Approve · @shop-page', 'Skip', 'Edit']);
    expect(card.buttons.find((b) => b.style === 5)?.url).toBe(`${hub.config.BETTER_AUTH_URL}/w/${ws.id}/leads/${lead.id}`);
    const sent = fake.sent(bot.token).find((c) => c.path === `/channels/${card.channelId}/messages`)!;
    expect(objectOf(sent.body).allowed_mentions).toEqual({ parse: [] });

    const decided = await call(ws.owner, ws, 'POST', `/leads/${lead.id}/decide`, { action: 'skip', version: lead.version });
    expect(decided.status).toBe(200);
    const done = await until(() => {
      const current = cardOf(card.messageId);
      return current && labels(current).length === 0 ? current : undefined;
    });
    expect(done.title).toContain('Skipped');
    // Only the first send of the card is a lead notice; the edit that strips the buttons is not.
    const notices = (await signalsAfter(systemPool, before, 'notice')).filter((s) => s.workspace_id === ws.id);
    expect(notices.map((s) => s.payload)).toEqual([{ workspaceId: ws.id, via: 'discord' }]);
    expect(fake.sent(bot.token).some((c) => c.path === '/users/@me/channels' && objectOf(c.body).recipient_id === viewerUser.id)).toBe(false);
  });

  it('sends at most ten cards a sync and twenty an hour to a user', async () => {
    const ws = await newWorkspace('dc-limit');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    for (let i = 0; i < 25; i++) await seedLead(ws);
    const cards = () => {
      const channel = dmOf(bot, user);
      return fake.sent(bot.token).filter((c) => c.method === 'POST' && c.path === `/channels/${channel}/messages` && c.status === 200).length;
    };
    await until(() => cards() >= 20, 10_000);
    await afterSyncs(ws);
    expect(cards()).toBe(20);
  });

  it('marks the link blocked when the user takes no DM, and sends again after their next interaction', async () => {
    const ws = await newWorkspace('dc-blocked');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    fake.failNext(bot.token, { path: '/users/@me/channels', status: 403, code: 50007, message: 'Cannot send messages to this user' });
    const lead = await seedLead(ws);
    await until(async () => (await linksOf(ws))[0]?.blocked_at);
    await afterSyncs(ws);
    expect(cardIn(bot, user, lead.draft)).toBeUndefined();
    const links = (await (await call(ws.owner, ws, 'GET', '/me/links')).json()) as MemberLinkList;
    expect(links.items).toEqual([expect.objectContaining({ channel: 'discord', blocked: true })]);

    // Any interaction of the user shows they can be reached again.
    expect(await slash(bot, user, 'link', 'ZZZZZZZZ')).toBe(ACTION_MESSAGES.invalidCode);
    await until(async () => (await linksOf(ws))[0]?.blocked_at === null);
    await waitCard(bot, user, lead.draft);
  });

  it('stops the bot when Discord rejects its token, keeping the token out of the recorded error', async () => {
    const ws = await newWorkspace('dc-revoked');
    const bot = await configure(ws);
    const identifies = fake.sessions(bot.token).identifies;
    fake.revoke(bot.token);
    await until(async () => (await botRow(ws))?.status === 'unauthorized');
    const row = (await botRow(ws))!;
    expect(row.last_error).toContain('4004');
    expect(row.last_error_code).toBe('NEED_SETUP');
    expect(row.last_error).not.toContain(bot.token);
    await until(() => !bots().workspaces.includes(ws.id));
    // No new session: the rejected token is not tried again until an admin saves one.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(fake.sessions(bot.token)).toMatchObject({ identifies, open: 0 });
    const links = (await (await call(ws.owner, ws, 'GET', '/me/links')).json()) as MemberLinkList;
    expect(links.discord.available).toBe(false);
    const integration = (await (await call(ws.owner, ws, 'GET', '/integrations/discord')).json()) as DiscordIntegration;
    expect(integration.status).toBe('unauthorized');
  });

  it('marks the bot no_guild when it is removed from its server', async () => {
    const ws = await newWorkspace('dc-kicked');
    const bot = await configure(ws);
    fake.removeGuild(bot.token, bot.guildId);
    await until(async () => (await botRow(ws))?.status === 'no_guild');
    expect((await call(ws.owner, ws, 'POST', '/me/links/codes', { channel: 'discord' })).status).toBe(409);
    // The session stays: the bot runs again as soon as it is invited back.
    expect(fake.sessions(bot.token).open).toBe(1);
    fake.addGuild(bot.token, { id: bot.guildId, name: bot.guildName });
    await until(async () => (await botRow(ws))?.status === 'ok');
  });

  it('resumes a dropped gateway session without identifying again', async () => {
    const ws = await newWorkspace('dc-resume');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const before = fake.sessions(bot.token);
    fake.drop(bot.token);
    await until(() => fake.sessions(bot.token).resumes === before.resumes + 1 && fake.sessions(bot.token).open === 1, 10_000);
    expect(fake.sessions(bot.token).identifies).toBe(before.identifies);
    expect(await slash(bot, user, 'unlink')).toBe(ACTION_MESSAGES.unlinked);
  });

  it('waits longer before each reconnect while Discord keeps closing the session for good, sweeps or not', async () => {
    const ws = await newWorkspace('dc-backoff');
    const bot = await configure(ws);
    const first = fake.sessions(bot.token).identifies;
    const sweeps = bots().progress.sweeps;
    // 4013 (invalid intents) right after every READY: the library gives up, the hub waits 300, 600, 1200, 2400 ms.
    fake.closeAfterReady(bot.token, 4013);
    await until(() => fake.sessions(bot.token).identifies >= first + 4, 15_000);
    const at = fake.sessions(bot.token).identifiedAt.slice(first);
    const gaps = at.slice(1).map((t, i) => t - at[i]!);
    expect(gaps[0]).toBeGreaterThanOrEqual(600);
    expect(gaps[1]).toBeGreaterThanOrEqual(1200);
    expect(gaps[2]).toBeGreaterThanOrEqual(2400);
    // Sweeps (every 500 ms) ran meanwhile and did not start the bot early.
    expect(bots().progress.sweeps - sweeps).toBeGreaterThanOrEqual(6);

    // While it waits, the settings page shows the error and when the bot tries again.
    const waiting = await until(async () => {
      const integration = (await (await call(ws.owner, ws, 'GET', '/integrations/discord')).json()) as DiscordIntegration;
      return integration.lastError === null ? undefined : integration;
    });
    expect(waiting.status).toBe('ok');
    expect(waiting.lastErrorCode).toBe('UPSTREAM_BROKEN');
    expect(waiting.lastError).toMatch(/^4013: .+ \(connecting again at \d{4}-\d{2}-\d{2}T[\d:.]+Z\)$/);
    expect(new Date(/at (\S+)\)$/.exec(waiting.lastError!)![1]!).getTime()).toBeGreaterThan(Date.now() - 1000);

    // Saving the bot again connects at once, with the wait back at its start.
    // The last refused session is open for a moment after READY; `configure` would take it for the new one.
    await until(() => fake.sessions(bot.token).open === 0);
    fake.closeAfterReady(bot.token, null);
    const identifies = fake.sessions(bot.token).identifies;
    await configure(ws, bot);
    expect(fake.sessions(bot.token).identifies).toBe(identifies + 1);
    await until(async () => (await botRow(ws))?.last_error === null);
    expect((await botRow(ws))?.last_error_code).toBeNull();
  });

  it('a long rate limit fails the call instead of holding the sync, and every bot still answers in time', async () => {
    const ws = await newWorkspace('dc-rate-limit');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const other = await newWorkspace('dc-rate-limit-other');
    const otherBot = await configure(other);
    const otherUser = await link(other, otherBot, other.owner);

    fake.failNext(bot.token, { path: '/users/@me/channels', status: 429, code: 0, retryAfter: 60 });
    const lead = await seedLead(ws);
    await fake.waitFor(bot.token, (c) => c.path === '/users/@me/channels' && c.status === 429);
    // Syncs keep finishing: none waits the minute out.
    await afterSyncs(ws);
    expect(cardIn(bot, user, lead.draft)).toBeUndefined();

    const otherLead = await seedLead(other);
    const card = await waitCard(otherBot, otherUser, otherLead.draft);
    const pressed = await press(otherBot, otherUser, card, button(card, 'Skip'));
    expect(pressed.callback.ackMs).toBeLessThan(3000);
    await until(async () => (await leadRow(otherLead.id)).status === 'skipped');
    expect(await slash(bot, user, 'unlink')).toBe(ACTION_MESSAGES.unlinked);
  });
});

describe('discord buttons', () => {
  it('skips and approves with the account on the button, answering before the database is reached', async () => {
    const ws = await newWorkspace('dc-press');
    const bot = await configure(ws);
    const account = await createAccount(ws, 'shop-page');
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);

    // The links are locked: the press is answered at once, the decision waits for the lock.
    const held = await holdLinks();
    let pushed: Pushed;
    try {
      pushed = await press(bot, user, card, button(card, /^Approve/));
      expect(callbackBody(pushed.callback)).toEqual({ type: 6 });
    } finally {
      await held.release();
    }
    expect(await followUp(bot, pushed)).toBe(ACTION_MESSAGES.approved);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'approved' });
    const [approved] = await audits(ws, 'lead.approved');
    expect(approved).toMatchObject({ actor_id: ws.owner.userId, metadata: { accountId: account, channel: 'discord' } });
    await until(() => {
      const current = cardOf(card.messageId);
      return current && labels(current).length === 0;
    });

    const second = await seedLead(ws);
    const secondCard = await waitCard(bot, user, second.draft);
    const skipped = await press(bot, user, secondCard, button(secondCard, 'Skip'));
    expect(await followUp(bot, skipped)).toBe(ACTION_MESSAGES.skipped);
    expect(await leadRow(second.id)).toMatchObject({ status: 'skipped' });
  });

  it('shows the account list in place and goes back', async () => {
    const ws = await newWorkspace('dc-accounts');
    const bot = await configure(ws);
    await createAccount(ws, 'page-one');
    await createAccount(ws, 'page-two');
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft, (c) => labels(c).includes('Other account…'));
    const opened = await press(bot, user, card, button(card, 'Other account…'));
    expect(callbackBody(opened.callback)).toEqual({ type: 6 });
    await originalEdit(bot, opened);
    const list = cardOf(card.messageId)!;
    expect(labels(list)).toEqual(['Approve · @page-one', 'Approve · @page-two', 'Back']);
    const back = await press(bot, user, list, button(list, 'Back'));
    await originalEdit(bot, back);
    expect(labels(cardOf(card.messageId)!)).toContain('Skip');
  });

  it('refuses a tampered button, a button of another user, an unlinked user and a viewer, with audits', async () => {
    const ws = await newWorkspace('dc-refuse');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);
    const skip = button(card, 'Skip');
    const tampered = skip.slice(0, 10) + (skip[10] === 'A' ? 'B' : 'A') + skip.slice(11);
    expect(refusalOf(await press(bot, user, card, tampered))).toBe(ACTION_MESSAGES.invalidButton);

    // Copied into another user's DMs, the button's MAC does not match that user.
    const other = newUser();
    expect(refusalOf(await press(bot, other, { messageId: card.messageId, channelId: snowflake() }, skip))).toBe(ACTION_MESSAGES.invalidButton);
    await until(async () => (await audits(ws, 'lead.decide_denied')).length === 2);

    // Signed for a user who is not linked.
    const unlinked = await press(bot, other, { messageId: card.messageId, channelId: snowflake() }, sign(ws, bot, other, { action: 'skip', leadId: lead.id, version: lead.version }));
    expect(callbackBody(unlinked.callback)).toEqual({ type: 6 });
    expect(await followUp(bot, unlinked)).toBe(ACTION_MESSAGES.notLinked);

    const viewer = await addMember(ws, 'dc-refuse-viewer', 'viewer');
    const viewerUser = await linkDirectly(ws, viewer);
    const viewerPress = await press(bot, viewerUser, { messageId: card.messageId, channelId: snowflake() }, sign(ws, bot, viewerUser, { action: 'skip', leadId: lead.id, version: lead.version }));
    expect(await followUp(bot, viewerPress)).toBe(ACTION_MESSAGES.role);

    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
    const denied = await audits(ws, 'lead.decide_denied');
    expect(denied.map((row) => [row.metadata.reason, row.metadata.channel])).toEqual([
      ['signature', 'discord'],
      ['signature', 'discord'],
      ['unlinked', 'discord'],
      ['role', 'discord'],
    ]);
  });

  it('a button pressed in a server is refused', async () => {
    const ws = await newWorkspace('dc-guild-press');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);
    const pushed = await interact(bot, {
      type: 3,
      guild_id: bot.guildId,
      channel_id: snowflake(),
      member: { user, roles: [], joined_at: new Date().toISOString(), permissions: '0' },
      message: { id: card.messageId, channel_id: card.channelId },
      data: { custom_id: button(card, 'Skip'), component_type: 2 },
    });
    expect(refusalOf(pushed)).toBe(DISCORD_MESSAGES.dmOnly);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted' });

    // A group DM has no server either, and is refused too.
    const group = await interact(bot, {
      type: 3,
      channel_id: card.channelId,
      channel: { id: card.channelId, type: 3 },
      user,
      message: { id: card.messageId, channel_id: card.channelId },
      data: { custom_id: button(card, 'Skip'), component_type: 2 },
    });
    expect(refusalOf(group)).toBe(DISCORD_MESSAGES.dmOnly);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
  });

  it('ignores an interaction of another application', async () => {
    const ws = await newWorkspace('dc-other-app');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);
    const pushed = fake.pushInteraction(bot.token, {
      type: 3,
      application_id: snowflake(),
      channel_id: card.channelId,
      user,
      message: { id: card.messageId, channel_id: card.channelId },
      data: { custom_id: button(card, 'Skip'), component_type: 2 },
    });
    await expect(fake.waitFor(bot.token, (c) => c.path.includes(pushed.token), 1000)).rejects.toThrow(/not made in time/);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
  });
});

describe('discord edit form', () => {
  it('opens the form with the draft, saves the new one, and refuses an out-of-date form', async () => {
    const ws = await newWorkspace('dc-edit');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);
    const edit = button(card, 'Edit');

    const opened = await press(bot, user, card, edit);
    const form = callbackBody(opened.callback);
    expect(form.type).toBe(9);
    expect(form.data?.custom_id).toBe(edit);
    expect(JSON.stringify(form.data?.components)).toContain(JSON.stringify(lead.draft));

    const saved = await submitForm(bot, user, card.channelId, edit, 'A better draft');
    expect(callbackBody(saved.callback)).toEqual({ type: 6 });
    expect(await followUp(bot, saved)).toBe(ACTION_MESSAGES.draftUpdated);
    expect(await leadRow(lead.id)).toMatchObject({ draft_text: 'A better draft', version: lead.version + 1 });
    await until(() => cardOf(card.messageId)?.description.includes('A better draft'));

    // The same form again carries the old version.
    const stale = await submitForm(bot, user, card.channelId, edit, 'Another draft');
    expect(await followUp(bot, stale)).toBe(ACTION_MESSAGES.outOfDate);
    expect(await leadRow(lead.id)).toMatchObject({ draft_text: 'A better draft' });
  });

  it('sends a draft too long for the form to the web, and answers in time when the database is stuck', async () => {
    const ws = await newWorkspace('dc-edit-long');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const long = await seedLead(ws, `Long ${'x'.repeat(4100)}`);
    const card = await waitCard(bot, user, long.draft.slice(0, 40));
    expect(refusalOf(await press(bot, user, card, button(card, 'Edit')))).toBe(DISCORD_MESSAGES.draftTooLong(`${hub.config.BETTER_AUTH_URL}/w/${ws.id}/leads/${long.id}`));

    const lead = await seedLead(ws);
    const other = await waitCard(bot, user, lead.draft);
    const held = await holdLinks();
    let pushed: Pushed;
    try {
      pushed = await press(bot, user, other, button(other, 'Edit'));
    } finally {
      await held.release();
    }
    expect(pushed.callback.ackMs).toBeLessThan(3000);
    expect(callbackBody(pushed.callback).type).toBe(4);
  });

  it('refuses the form to a viewer, and to a member made viewer after opening it', async () => {
    const ws = await newWorkspace('dc-edit-role');
    const bot = await configure(ws);
    const operator = await addMember(ws, 'dc-edit-role-op', 'operator');
    const user = await link(ws, bot, operator);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);
    const edit = button(card, 'Edit');
    expect(callbackBody(await press(bot, user, card, edit).then((p) => p.callback)).type).toBe(9);

    await su.query(`update member set role = 'viewer' where id = $1`, [operator.memberId]);
    const submitted = await submitForm(bot, user, card.channelId, edit, 'Not allowed');
    expect(await followUp(bot, submitted)).toBe(ACTION_MESSAGES.role);
    expect(await leadRow(lead.id)).toMatchObject({ draft_text: lead.draft, version: lead.version });

    const viewer = await addMember(ws, 'dc-edit-role-viewer', 'viewer');
    const viewerUser = await linkDirectly(ws, viewer);
    const pressed = await press(bot, viewerUser, { messageId: card.messageId, channelId: snowflake() }, sign(ws, bot, viewerUser, { action: 'edit', leadId: lead.id, version: lead.version }));
    expect(refusalOf(pressed)).toBe(ACTION_MESSAGES.role);

    await until(async () => (await audits(ws, 'lead.draft_edit_denied')).length === 2);
    expect((await audits(ws, 'lead.draft_edit_denied')).map((row) => [row.metadata.reason, row.metadata.memberId, row.metadata.channel])).toEqual([
      ['role', operator.memberId, 'discord'],
      ['role', viewer.memberId, 'discord'],
    ]);
    expect(await leadRow(lead.id)).toMatchObject({ draft_text: lead.draft, version: lead.version });
  });
});

describe('discord membership', () => {
  it('a removed member loses the link, the card says so, and an old button is refused', async () => {
    const ws = await newWorkspace('dc-removed');
    const bot = await configure(ws);
    const operator = await addMember(ws, 'dc-removed-operator', 'operator');
    const user = await link(ws, bot, operator);
    const lead = await seedLead(ws);
    const card = await waitCard(bot, user, lead.draft);

    const removed = await ws.owner.browser.post('/api/auth/organization/remove-member', { memberIdOrEmail: operator.memberId, organizationId: ws.id });
    expect(removed.status).toBe(200);
    expect(await linksOf(ws)).toEqual([]);
    const revoked = await until(() => {
      const current = cardOf(card.messageId);
      return current?.footer === 'This link was removed.' ? current : undefined;
    });
    expect(revoked.buttons).toEqual([]);

    const pressed = await press(bot, user, card, button(card, 'Skip'));
    expect(await followUp(bot, pressed)).toBe(ACTION_MESSAGES.notLinked);
    expect(await leadRow(lead.id)).toMatchObject({ status: 'drafted', version: lead.version });
    expect((await audits(ws, 'lead.decide_denied')).map((row) => [row.metadata.reason, row.metadata.channel])).toEqual([['unlinked', 'discord']]);
  });
});

describe('discord leader', () => {
  it('only one hub runs a gateway session, and another takes over once the leader closes', async () => {
    const ws = await newWorkspace('dc-leader');
    const bot = await configure(ws);
    const user = await link(ws, bot, ws.owner);
    const standby = await startTestHub({
      env: { HUB_DISCORD_API_ROOT: `${fake.url}/api`, HUB_KEK: hub.config.HUB_KEK.toString('base64') },
      discord: DISCORD,
    });
    const standbyBots = standby.app.get(DiscordBots, { strict: false });
    try {
      await until(() => standbyBots.progress.lockAttempts >= 3);
      expect(standbyBots.leading).toBe(false);
      expect(fake.sessions(bot.token)).toMatchObject({ identifies: 1, open: 1 });

      // An interaction in flight when the leader stops still gets its answer: stopping drains it.
      const held = await holdLinks();
      const pushed = fake.pushInteraction(bot.token, {
        type: 2,
        guild_id: bot.guildId,
        channel_id: snowflake(),
        member: { user, roles: [], joined_at: new Date().toISOString(), permissions: '0' },
        data: { id: snowflake(), name: 'unlink', type: 1 },
      });
      await fake.waitFor(bot.token, (c) => c.path === `/interactions/${pushed.id}/${pushed.token}/callback`);
      const leader = hub;
      const closing = leader.close();
      setTimeout(() => void held.release(), 500);
      const startedAt = Date.now();
      await closing;
      expect(Date.now() - startedAt).toBeLessThan(9000);
      expect(fake.sent(bot.token).some((c) => c.path === `/webhooks/${bot.applicationId}/${pushed.token}/messages/@original`)).toBe(true);
      hub = standby;
      await until(() => standbyBots.workspaces.includes(ws.id) && fake.sessions(bot.token).open === 1, 5000);
      expect(fake.sessions(bot.token).identifies).toBe(2);
      // The new leader answers.
      expect(await slash(bot, user, 'unlink')).toBe(ACTION_MESSAGES.notLinked);
    } finally {
      if (hub !== standby) await standby.close();
    }
  });
});

describe('discord first answers', () => {
  it('every interaction of the file was answered within three seconds', () => {
    const acks = allBots.flatMap((bot) => fake.sent(bot.token).filter((c) => c.ackMs !== undefined));
    expect(acks.length).toBeGreaterThan(20);
    for (const ack of acks) expect(ack.ackMs).toBeLessThan(3000);
  });
});
