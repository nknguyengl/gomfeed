import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { DiscordAPIError, HTTPError, RateLimitError } from '@discordjs/rest';
import { DiscordBotToken } from '@gomfeed/contracts';
import type { PostAccount } from '@gomfeed/contracts';
import { ApplicationCommandOptionType, ApplicationCommandType, ButtonStyle, Routes, type APIApplicationCommand, type APIButtonComponentWithCustomId } from 'discord-api-types/v10';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeScoped, encodeScoped, ENCODED_MAX, scopedKey, type CallbackPayload, type CallbackScope } from '../../src/modules/approval/adapters/chat/callback-codec.ts';
import { defaultAccount, planAccountChoice, planCard, planRevoked, type CardLead, type CardRecipient } from '../../src/modules/approval/adapters/chat/card-model.ts';
import { BotUnauthorized } from '../../src/modules/approval/adapters/chat/chat-transport.ts';
import { LeaderLock, type LockClient } from '../../src/modules/approval/adapters/chat/leader-lock.ts';
import {
  BUTTON_LABEL_MAX,
  BUTTONS_PER_ROW_MAX,
  CUSTOM_ID_MAX,
  EMBED_DESCRIPTION_MAX,
  EMBED_TOTAL_MAX,
  embedLength,
  ephemeral,
  escapeMarkdown,
  MESSAGE_CONTENT_MAX,
  renderPlan,
  ROWS_MAX,
} from '../../src/modules/approval/adapters/discord/card-render.ts';
import {
  deliveryOf,
  discordErrorText,
  discordRest,
  isDiscordGateway,
  safeGateway,
  DEFAULT_DISCORD_API_ROOT,
  type DiscordRest,
} from '../../src/modules/approval/adapters/discord/discord-api.ts';
import { restartDelay, sameCommands } from '../../src/modules/approval/adapters/discord/discord-bots.ts';
import { draftValue, GUILD_COMMANDS } from '../../src/modules/approval/adapters/discord/discord-interactions.ts';
import { createLogger } from '../../src/platform/logger.ts';
import { startFakeDiscord, type FakeDiscord } from '../fake-discord-api.ts';

const kek = randomBytes(32);
const ws = randomUUID();
const leadId = randomUUID();
const accountId = randomUUID();
const UINT64_MAX = '18446744073709551615';

describe('discord button codec', () => {
  const key = scopedKey(kek, ws, 'discord-callback');
  const scope: CallbackScope = { chatId: '1200000000000000001', botId: '1100000000000000001', ids: 'uint64' };
  const payloads: CallbackPayload[] = [
    { action: 'approve', leadId, version: 7, accountId },
    { action: 'skip', leadId, version: 1 },
    { action: 'edit', leadId, version: 0xffff_ffff },
    { action: 'accounts', leadId, version: 3 },
    { action: 'back', leadId, version: 3 },
  ];

  it('round-trips every action within a custom id of 100 characters', () => {
    for (const payload of payloads) {
      const data = encodeScoped(key, payload, scope);
      expect(data.length).toBeLessThanOrEqual(Math.min(ENCODED_MAX, CUSTOM_ID_MAX));
      expect(decodeScoped(key, data, scope)).toEqual(payload);
    }
  });

  it('takes snowflakes up to the largest unsigned 64-bit id, and nothing above or signed', () => {
    const top: CallbackScope = { chatId: UINT64_MAX, botId: UINT64_MAX, ids: 'uint64' };
    const data = encodeScoped(key, payloads[1]!, top);
    expect(decodeScoped(key, data, top)).toEqual(payloads[1]);
    expect(() => encodeScoped(key, payloads[1]!, { ...top, chatId: '18446744073709551616' })).toThrow(TypeError);
    expect(() => encodeScoped(key, payloads[1]!, { ...top, chatId: '-1' })).toThrow(TypeError);
    expect(decodeScoped(key, data, { ...top, chatId: '18446744073709551616' })).toBeNull();
  });

  it('binds the button to the user and the bot it was sent to', () => {
    const data = encodeScoped(key, payloads[0]!, scope);
    expect(decodeScoped(key, data, { ...scope, chatId: '1200000000000000002' })).toBeNull();
    expect(decodeScoped(key, data, { ...scope, botId: '1100000000000000002' })).toBeNull();
    expect(decodeScoped(scopedKey(kek, randomUUID(), 'discord-callback'), data, scope)).toBeNull();
  });

  it('uses a key of its own: a Telegram key does not open a Discord button', () => {
    const telegram = scopedKey(kek, ws, 'telegram-callback');
    expect(telegram.equals(key)).toBe(false);
    expect(decodeScoped(telegram, encodeScoped(key, payloads[1]!, scope), scope)).toBeNull();
  });

  it('refuses a button with any byte changed', () => {
    const bytes = Buffer.from(encodeScoped(key, payloads[0]!, scope), 'base64url');
    for (let i = 0; i < bytes.length; i++) {
      const changed = Buffer.from(bytes);
      changed[i] = changed[i]! ^ 0x01;
      expect(decodeScoped(key, changed.toString('base64url'), scope)).toBeNull();
    }
  });
});

const account = (handle: string, id = randomUUID()): PostAccount => ({ id: id as PostAccount['id'], platform: 'facebook', handle, label: null, via: 'own' });

function lead(overrides: Partial<CardLead> = {}): CardLead {
  return {
    id: leadId,
    version: 4,
    status: 'drafted',
    score: 0.82,
    channel: 'facebook',
    author: '@everyone **Jane**',
    postText: 'Looking for a <@123> tool [link](https://evil.test) & `tips`',
    postUrl: 'https://facebook.com/post/1',
    draftText: 'Try _this_ one',
    draftNeedsReview: false,
    assigneeMemberId: null,
    assigneeName: null,
    ...overrides,
  };
}

const memberId = randomUUID();
function recipient(overrides: Partial<CardRecipient> = {}): CardRecipient {
  const accounts = overrides.accounts ?? [account('page')];
  return { memberId, canApprove: true, canEdit: true, mayTakeOver: false, accounts, defaultAccount: defaultAccount(accounts, null), ...overrides };
}

const WEB = 'https://hub.example/w/ws/leads/1';
const sign = (payload: CallbackPayload) => `cb:${payload.action}:${payload.accountId ?? ''}`;
const buttonsOf = (message: ReturnType<typeof renderPlan>) => message.components.flatMap((row) => row.components);
const labelsOf = (message: ReturnType<typeof renderPlan>) =>
  buttonsOf(message)
    .filter((button): button is APIButtonComponentWithCustomId => 'custom_id' in button)
    .map((button) => button.label);

describe('discord card render', () => {
  it('escapes markdown from the post, the author and the draft, and mentions nobody', () => {
    const message = renderPlan(planCard(lead(), recipient(), WEB), sign);
    const description = message.embeds[0]!.description!;
    expect(description).toContain('@everyone \\*\\*Jane\\*\\*');
    expect(description).toContain('\\<@123\\>');
    expect(description).toContain('\\[link\\]\\(https://evil.test\\)');
    expect(description).toContain('Try \\_this\\_ one');
    expect(message.allowed_mentions).toEqual({ parse: [] });
    expect(escapeMarkdown('a-b|c~d#e>f')).toBe('a\\-b\\|c\\~d\\#e\\>f');
    expect(ephemeral('x'.repeat(3000)).content).toHaveLength(MESSAGE_CONTENT_MAX);
  });

  it('offers approve with the default account, skip and edit, signed, and the web link', () => {
    const page = account('page');
    const message = renderPlan(planCard(lead(), recipient({ accounts: [page], defaultAccount: page }), WEB), sign);
    expect(labelsOf(message)).toEqual(['Approve · @page', 'Skip', 'Edit']);
    const buttons = buttonsOf(message);
    expect(buttons.map((button) => button.style)).toEqual([ButtonStyle.Success, ButtonStyle.Danger, ButtonStyle.Secondary, ButtonStyle.Link]);
    expect(buttons.at(-1)).toMatchObject({ url: WEB });
    expect((buttons[0] as APIButtonComponentWithCustomId).custom_id).toBe(`cb:approve:${page.id}`);
  });

  it('gives a viewer and a lead someone else holds no buttons', () => {
    expect(labelsOf(renderPlan(planCard(lead(), recipient({ canApprove: false, canEdit: false }), WEB), sign))).toEqual([]);
    const held = lead({ assigneeMemberId: randomUUID(), assigneeName: 'Bob' });
    expect(labelsOf(renderPlan(planCard(held, recipient(), WEB), sign))).toEqual([]);
    expect(labelsOf(renderPlan(planCard(lead({ status: 'approved' }), recipient(), WEB), sign))).toEqual([]);
  });

  it('packs a long account list within five rows of five', () => {
    const accounts = Array.from({ length: 6 }, (_, i) => account(`page-${i}-${'x'.repeat(90)}`));
    const message = renderPlan(planAccountChoice(lead(), recipient({ accounts, defaultAccount: null }), WEB), sign);
    expect(message.components.length).toBeLessThanOrEqual(ROWS_MAX);
    for (const row of message.components) expect(row.components.length).toBeLessThanOrEqual(BUTTONS_PER_ROW_MAX);
    const labels = labelsOf(message);
    expect(labels.at(-1)).toBe('Back');
    expect(labels).toHaveLength(7);
    for (const label of labels) expect(label?.length).toBeLessThanOrEqual(BUTTON_LABEL_MAX);
  });

  it('stays within the embed limits, whatever the draft', () => {
    const message = renderPlan(planCard(lead({ draftText: '*'.repeat(10_000), postText: '_'.repeat(10_000) }), recipient(), WEB), sign);
    const embed = message.embeds[0]!;
    expect(embed.description!.length).toBeLessThanOrEqual(EMBED_DESCRIPTION_MAX);
    expect(embedLength(embed)).toBeLessThanOrEqual(EMBED_TOTAL_MAX);
    expect(embed.description).toContain('\\(truncated, open on web\\)');
  });

  it('takes the buttons off a revoked card and says why', () => {
    const revoked = renderPlan(planRevoked(lead(), WEB), sign);
    expect(revoked.components).toEqual([]);
    expect(revoked.embeds[0]!.footer?.text).toBe('This link was removed.');
    expect(renderPlan(planRevoked(null, WEB), sign).embeds[0]).toEqual({ description: 'This link was removed.' });
  });
});

const apiError = (status: number, code: number, message = 'x') =>
  new DiscordAPIError({ code, message }, code, status, 'POST', 'https://discord.com/api/v10/channels/1/messages', { files: undefined, body: undefined });

describe('discord delivery outcome', () => {
  it('maps Discord’s answers to what the card outbox does next', () => {
    expect(deliveryOf(apiError(403, 50007))).toEqual({ kind: 'blocked' });
    expect(deliveryOf(apiError(403, 50001))).toEqual({ kind: 'blocked' });
    expect(deliveryOf(apiError(404, 10008))).toEqual({ kind: 'gone' });
    expect(deliveryOf(apiError(404, 10003))).toEqual({ kind: 'gone' });
    expect(deliveryOf(apiError(400, 50035))).toEqual({ kind: 'failed', badRequest: true });
    expect(deliveryOf(new HTTPError(502, 'Bad Gateway', 'POST', 'https://discord.com/api/v10/x', { files: undefined, body: undefined }))).toEqual({
      kind: 'failed',
      badRequest: false,
    });
    expect(deliveryOf(new Error('socket hang up'))).toEqual({ kind: 'failed', badRequest: false });
    expect(() => deliveryOf(apiError(401, 0))).toThrow(BotUnauthorized);
  });
});

describe('discord rate limits', () => {
  let fake: FakeDiscord;
  const token = `${'A'.repeat(26)}.${'B'.repeat(6)}.${'C'.repeat(38)}`;
  const DM = '/users/@me/channels';
  const openDm = (rest: DiscordRest) => rest.post(Routes.userChannels(), { body: { recipient_id: '1200000000000000009' } });
  const dmCalls = () => fake.sent(token).filter((c) => c.path === DM);

  beforeAll(async () => {
    fake = await startFakeDiscord();
    fake.registerBot({ token, applicationId: '1100000000000000002', userId: '1100000000000000003', username: 'limits', guilds: [] });
  });
  afterAll(async () => {
    await fake.close();
  });

  it('a bot waits out a short rate limit and fails a long one at once, to be tried again later', async () => {
    const rest = discordRest(token, { apiRoot: `${fake.url}/api` });
    try {
      fake.failNext(token, { path: DM, status: 429, code: 0, retryAfter: 0.2 });
      await expect(openDm(rest)).resolves.toMatchObject({ type: 1 });
      expect(dmCalls().map((c) => c.status)).toEqual([429, 200]);

      fake.failNext(token, { path: DM, status: 429, code: 0, retryAfter: 60 });
      const startedAt = Date.now();
      const failure = await openDm(rest).catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(RateLimitError);
      expect(deliveryOf(failure)).toEqual({ kind: 'failed', badRequest: false });
      // The bucket stays limited: the next call fails without reaching Discord.
      await expect(openDm(rest)).rejects.toBeInstanceOf(RateLimitError);
      expect(Date.now() - startedAt).toBeLessThan(2000);
      expect(dmCalls().map((c) => c.status)).toEqual([429, 200, 429]);
    } finally {
      rest.close();
    }
  });

  it('answers to interactions never wait on a rate limit', async () => {
    const answers = discordRest(token, { apiRoot: `${fake.url}/api`, use: 'interaction' });
    try {
      const before = dmCalls().length;
      fake.failNext(token, { path: DM, status: 429, code: 0, retryAfter: 0.5 });
      const startedAt = Date.now();
      await expect(openDm(answers)).rejects.toBeInstanceOf(RateLimitError);
      expect(Date.now() - startedAt).toBeLessThan(400);
      expect(dmCalls().slice(before).map((c) => c.status)).toEqual([429]);
    } finally {
      answers.close();
    }
  });
});

describe('discord error text', () => {
  const token = `${'A'.repeat(26)}.${'B'.repeat(6)}.${'C'.repeat(38)}`;

  it('removes bot and interaction tokens, wherever they appear', () => {
    const text = discordErrorText(new Error(`fetch failed for ${token} at /webhooks/123/itk_secret.value/messages and /interactions/9/aW50ZXJhY3Rpb24/callback`));
    expect(text).not.toContain(token);
    expect(text).not.toContain('itk_secret');
    expect(text).not.toContain('aW50ZXJhY3Rpb24');
    expect(text).toContain('/webhooks/123/[redacted]');
    expect(discordErrorText(new Error('bad: short-token'), 'short-token')).toBe('network: bad: [redacted]');
  });

  it('keeps Discord’s status, code and message, at most 500 characters', () => {
    expect(discordErrorText(apiError(403, 50007, 'Cannot send messages to this user'))).toBe('403 50007: Cannot send messages to this user');
    expect(discordErrorText(apiError(400, 50035, 'x'.repeat(1000))).length).toBe(500);
  });
});

describe('discord gateway address', () => {
  const info = { url: 'wss://evil.example', shards: 1, session_start_limit: { total: 1000, remaining: 999, reset_after: 0, max_concurrency: 1 } };

  it('only connects to *.discord.gg with Discord’s own API root', () => {
    expect(isDiscordGateway('wss://gateway.discord.gg')).toBe(true);
    expect(isDiscordGateway('wss://gateway-us-east1-b.discord.gg/?v=10')).toBe(true);
    expect(isDiscordGateway('wss://discord.gg.evil.example')).toBe(false);
    expect(isDiscordGateway('ws://gateway.discord.gg')).toBe(false);
    expect(safeGateway(info, DEFAULT_DISCORD_API_ROOT).url).toBe('wss://gateway.discord.gg');
    expect(safeGateway(info, 'http://127.0.0.1:3113/api').url).toBe('wss://evil.example');
  });
});

describe('discord bot restarts', () => {
  it('waits 30 s, doubling each failure in a row, 15 minutes at most', () => {
    expect([1, 2, 3, 4, 5].map((n) => restartDelay(n))).toEqual([30_000, 60_000, 120_000, 240_000, 480_000]);
    expect(restartDelay(6)).toBe(900_000);
    expect(restartDelay(50)).toBe(900_000);
    expect(restartDelay(0)).toBe(30_000);
    expect(restartDelay(3, 300)).toBe(1200);
  });
});

describe('discord guild commands', () => {
  const asRegistered = (wanted: typeof GUILD_COMMANDS): APIApplicationCommand[] =>
    wanted.map((command, i) => ({
      ...command,
      id: String(1000 + i),
      application_id: '1',
      guild_id: '2',
      version: '1',
      default_member_permissions: null,
      type: command.type ?? ApplicationCommandType.ChatInput,
      description: 'description' in command ? command.description : '',
    })) as APIApplicationCommand[];

  it('treats the registered commands as the same, in any order', () => {
    expect(sameCommands(asRegistered(GUILD_COMMANDS), GUILD_COMMANDS)).toBe(true);
    expect(sameCommands(asRegistered(GUILD_COMMANDS).reverse(), GUILD_COMMANDS)).toBe(true);
  });

  it('registers again when a command is missing, extra or changed', () => {
    expect(sameCommands([], GUILD_COMMANDS)).toBe(false);
    expect(sameCommands(asRegistered(GUILD_COMMANDS).slice(1), GUILD_COMMANDS)).toBe(false);
    const extra = asRegistered([...GUILD_COMMANDS, { type: ApplicationCommandType.ChatInput, name: 'ping', description: 'Ping' }]);
    expect(sameCommands(extra, GUILD_COMMANDS)).toBe(false);
    const changed = asRegistered(GUILD_COMMANDS).map((command) =>
      command.name === 'link'
        ? { ...command, options: [{ type: ApplicationCommandOptionType.String, name: 'code', description: 'Code', required: false }] }
        : command,
    ) as APIApplicationCommand[];
    expect(sameCommands(changed, GUILD_COMMANDS)).toBe(false);
  });
});

describe('discord edit form', () => {
  it('finds the draft in an action row or a label', () => {
    expect(draftValue([{ type: 1, components: [{ type: 4, custom_id: 'draft', value: 'one' }] }])).toBe('one');
    expect(draftValue([{ type: 18, component: { type: 4, custom_id: 'draft', value: 'two' } }])).toBe('two');
    expect(draftValue([{ type: 1, components: [{ type: 4, custom_id: 'other', value: 'x' }] }])).toBeNull();
    expect(draftValue([null, 'x', { components: 'no' }])).toBeNull();
  });
});

describe('discord bot token shape', () => {
  it('accepts the portal’s token shape and refuses anything else', () => {
    const token = `${Buffer.from('1100000000000000001').toString('base64url')}.${randomBytes(4).toString('base64url')}.${randomBytes(27).toString('base64url')}`;
    expect(DiscordBotToken.safeParse(token).success).toBe(true);
    expect(DiscordBotToken.safeParse(`Bot ${token}`).success).toBe(false);
    expect(DiscordBotToken.safeParse('123456:ABC-telegram').success).toBe(false);
    expect(DiscordBotToken.safeParse('').success).toBe(false);
  });
});

class IdleLockClient extends EventEmitter implements LockClient {
  async connect(): Promise<void> {}
  async query(text: string): Promise<{ rows: Record<string, unknown>[] }> {
    if (text.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
    return { rows: [] };
  }
  async end(): Promise<void> {}
}

describe('discord leader lock', () => {
  it('names itself in its logs: Telegram by default, Discord when asked', async () => {
    const lines: string[] = [];
    const logger = createLogger({ name: 'leader-lock-test', level: 'info', destination: { write: (line: string) => void lines.push(line) } });
    const start = async (name?: string) => {
      const lock = new LeaderLock({
        connect: () => new IdleLockClient(),
        key: 'test-lock',
        channel: 'hub_discord',
        retryMs: 20,
        pingMs: 50,
        queryTimeoutMs: 1000,
        stopTimeoutMs: 1000,
        logger,
        ...(name === undefined ? {} : { name }),
        onAcquired: async () => undefined,
        onLost: async () => undefined,
        onNotify: () => undefined,
      });
      lock.start();
      const deadline = Date.now() + 2000;
      while (!lock.leading && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
      await lock.stop();
    };
    await start();
    await start('discord leader');
    const messages = lines.map((line) => (JSON.parse(line) as { msg: string }).msg);
    expect(messages).toContain('telegram leader: lock taken');
    expect(messages).toContain('discord leader: lock taken');
  });
});
