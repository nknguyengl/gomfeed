// A fake Discord API for tests and the e2e hub: the REST routes the hub calls under `/api/v10`, a
// gateway (HELLO, IDENTIFY, READY, heartbeats, RESUME) on `/gateway`, and control routes under
// `/__control` to register bots, dispatch interactions, make calls fail and read back every call.
// Listens on 127.0.0.1 only; never reaches Discord.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

/** One REST call the hub made; `path` is under the versioned root, without its query. */
export interface SentCall {
  method: string;
  path: string;
  body: unknown;
  /** Epoch milliseconds. */
  at: number;
  status: number;
  /** What the fake answered: the message of a create or edit, `{code, message}` on a failure. */
  result?: unknown;
  /** First callback of an interaction only: milliseconds from its dispatch to this answer. */
  ackMs?: number;
}

export interface FakeDiscordBot {
  token: string;
  applicationId: string;
  userId: string;
  username: string;
  guilds: { id: string; name: string }[];
}

/** A failure of the next call to `path` (any method unless `method` is set). */
export interface FakeDiscordFailure {
  path: string;
  status: number;
  code: number;
  message?: string;
  method?: string;
  /** With status 429: seconds Discord asks to wait (default 0.05), sent as `Retry-After` and the bucket's reset. */
  retryAfter?: number;
}

export interface GatewaySessions {
  /** IDENTIFY accepted (new sessions). */
  identifies: number;
  /** When each accepted IDENTIFY arrived (ms since the epoch). */
  identifiedAt: number[];
  /** RESUME accepted. */
  resumes: number;
  /** IDENTIFY of the bot refused with 4004 (after `revoke`). */
  refused: number;
  /** Sockets of the token identified or resumed and still open. */
  open: number;
}

export interface FakeDiscord {
  /** Origin of the fake; `HUB_DISCORD_API_ROOT` is this plus `/api`. */
  url: string;
  registerBot(bot: FakeDiscordBot): void;
  /**
   * Dispatches the interaction as INTERACTION_CREATE to the bot's open session (its application
   * and DM channel unless the interaction names others); returns its id and token.
   */
  pushInteraction(token: string, interaction: Record<string, unknown>): { id: string; token: string };
  sent(token: string): SentCall[];
  failNext(token: string, failure: FakeDiscordFailure): void;
  /** The bot leaves the guild: GUILD_DELETE is dispatched, its guild routes answer 403. */
  removeGuild(token: string, guildId: string): void;
  /** The bot joins the guild: GUILD_CREATE is dispatched. */
  addGuild(token: string, guild: { id: string; name: string }): void;
  /** The token stops working: REST answers 401, open sockets close with 4004, IDENTIFY is refused. */
  revoke(token: string): void;
  /** Closes the bot's open sockets with 4000, so the client resumes. */
  drop(token: string): void;
  /**
   * From now on every session of the bot is closed with `code` right after its READY (open ones
   * at once), as Discord does with a close it refuses to resume; null stops it.
   */
  closeAfterReady(token: string, code: number | null): void;
  sessions(token: string): GatewaySessions;
  /** A message as Discord shows it now (after every edit), or undefined. */
  message(id: string): FakeDiscordMessage | undefined;
  waitFor(token: string, predicate: (call: SentCall) => boolean, ms?: number): Promise<SentCall>;
  close(): Promise<void>;
}

export interface FakeDiscordMessage {
  id: string;
  channel_id: string;
  content: string;
  embeds: unknown[];
  components: unknown[];
}

interface Session {
  id: string;
  seq: number;
  /** Every dispatch of the session, replayed after a RESUME from the client's sequence. */
  events: { s: number; t: string; d: unknown }[];
  socket: WebSocket | null;
}

interface PendingInteraction {
  botToken: string;
  token: string;
  dispatchedAt: number;
  acked: boolean;
  /** The message a component interaction came from: `@original` of a deferred update edits it. */
  messageId: string | null;
}

interface BotState extends FakeDiscordBot {
  calls: SentCall[];
  failures: FakeDiscordFailure[];
  commands: Map<string, unknown[]>;
  sessions: Map<string, Session>;
  identifies: number;
  identifiedAt: number[];
  resumes: number;
  refused: number;
  revoked: boolean;
  closeAfterReady: number | null;
}

const API_PREFIX = '/api/v10';
const HEARTBEAT_MS = 30_000;
const dmChannels = new Map<string, string>();
let nextId = 1_200_000_000_000_000_000n;
const snowflake = () => (nextId++).toString();

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw === '' ? null : (JSON.parse(raw) as unknown);
}

const objectOf = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.writableEnded) return;
  if (status === 204 || body === undefined) {
    res.writeHead(status, headers);
    res.end();
    return;
  }
  res.writeHead(status, { ...headers, 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };
const error = (status: number, code: number, message: string): Answer => ({ status, body: { code, message } });

export async function startFakeDiscord(options: { port?: number } = {}): Promise<FakeDiscord> {
  const bots = new Map<string, BotState>();
  const interactions = new Map<string, PendingInteraction>();
  const messages = new Map<string, FakeDiscordMessage>();
  const waiters = new Set<() => void>();
  let origin = '';

  const botOf = (token: string): BotState => {
    const bot = bots.get(token);
    if (!bot) throw new Error('fake Discord: no bot registered for this token');
    return bot;
  };
  const botOfApplication = (applicationId: string) => [...bots.values()].find((bot) => bot.applicationId === applicationId);

  const dispatch = (bot: BotState, t: string, d: unknown) => {
    for (const session of bot.sessions.values()) {
      const event = { s: ++session.seq, t, d };
      session.events.push(event);
      session.socket?.send(JSON.stringify({ op: 0, ...event }));
    }
  };

  const openSockets = (bot: BotState) => [...bot.sessions.values()].filter((s) => s.socket !== null).length;

  const user = (bot: BotState) => ({ id: bot.userId, username: bot.username, discriminator: '0', global_name: null, avatar: null, bot: true });

  const storeMessage = (channelId: string, body: Record<string, unknown>, id = snowflake()): FakeDiscordMessage => {
    const message = {
      id,
      channel_id: channelId,
      content: typeof body.content === 'string' ? body.content : '',
      embeds: Array.isArray(body.embeds) ? body.embeds : [],
      components: Array.isArray(body.components) ? body.components : [],
    };
    messages.set(id, message);
    return message;
  };
  const messageView = (bot: BotState, message: FakeDiscordMessage) => ({ ...message, author: { id: bot.userId, username: bot.username, bot: true }, type: 0 });

  function editMessage(bot: BotState, message: FakeDiscordMessage, body: Record<string, unknown>): Answer {
    if (body.content !== undefined) message.content = String(body.content);
    if (Array.isArray(body.embeds)) message.embeds = body.embeds;
    if (Array.isArray(body.components)) message.components = body.components;
    return { status: 200, body: messageView(bot, message) };
  }

  /** A route authorized by the bot token. */
  function botRoute(bot: BotState, method: string, path: string, body: unknown): Answer {
    const data = objectOf(body);
    if (method === 'GET' && path === '/gateway/bot') {
      return {
        status: 200,
        body: {
          url: `${origin.replace(/^http/, 'ws')}/gateway`,
          shards: 1,
          session_start_limit: { total: 1000, remaining: 1000, reset_after: 0, max_concurrency: 1 },
        },
      };
    }
    if (method === 'GET' && path === '/users/@me') return { status: 200, body: user(bot) };
    if (method === 'GET' && (path === '/applications/@me' || path === '/oauth2/applications/@me')) {
      return { status: 200, body: { id: bot.applicationId, name: bot.username, bot_public: false, bot: user(bot), flags: 0 } };
    }
    if (method === 'POST' && path === '/users/@me/channels') {
      const recipient = String(data.recipient_id ?? '');
      if (!/^\d{17,20}$/.test(recipient)) return error(400, 50035, 'Invalid Form Body');
      let id = dmChannels.get(recipient);
      if (!id) dmChannels.set(recipient, (id = snowflake()));
      return { status: 200, body: { id, type: 1, recipients: [{ id: recipient }] } };
    }
    let match = /^\/guilds\/(\d+)$/.exec(path);
    if (method === 'GET' && match) {
      const guild = bot.guilds.find((g) => g.id === match![1]);
      return guild ? { status: 200, body: { id: guild.id, name: guild.name } } : error(403, 50001, 'Missing Access');
    }
    match = /^\/applications\/(\d+)\/guilds\/(\d+)\/commands$/.exec(path);
    if (match && (method === 'GET' || method === 'PUT')) {
      if (match[1] !== bot.applicationId) return error(403, 50001, 'Missing Access');
      const guildId = match[2]!;
      if (!bot.guilds.some((g) => g.id === guildId)) return error(403, 50001, 'Missing Access');
      if (method === 'PUT') {
        if (!Array.isArray(body)) return error(400, 50035, 'Invalid Form Body');
        bot.commands.set(
          guildId,
          body.map((command) => ({ ...objectOf(command), id: snowflake(), application_id: bot.applicationId, guild_id: guildId, version: snowflake() })),
        );
      }
      return { status: 200, body: bot.commands.get(guildId) ?? [] };
    }
    match = /^\/channels\/(\d+)\/messages$/.exec(path);
    if (method === 'POST' && match) {
      if (data.content === undefined && !Array.isArray(data.embeds)) return error(400, 50006, 'Cannot send an empty message');
      return { status: 200, body: messageView(bot, storeMessage(match[1]!, data)) };
    }
    match = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(path);
    if (method === 'PATCH' && match) {
      const message = messages.get(match[2]!);
      if (!message || message.channel_id !== match[1]) return error(404, 10008, 'Unknown Message');
      return editMessage(bot, message, data);
    }
    return error(404, 0, '404: Not Found');
  }

  /** Interaction callback and webhook routes: authorized by the interaction token, not the bot token. */
  function interactionRoute(method: string, path: string, body: unknown): { bot: BotState; answer: Answer; ackMs?: number } | null {
    const data = objectOf(body);
    let match = /^\/interactions\/(\d+)\/([^/]+)\/callback$/.exec(path);
    if (match && method === 'POST') {
      const pending = interactions.get(match[1]!);
      if (!pending || pending.token !== match[2]) return null;
      const bot = botOf(pending.botToken);
      if (pending.acked) return { bot, answer: error(400, 40060, 'Interaction has already been acknowledged.') };
      pending.acked = true;
      const ackMs = Date.now() - pending.dispatchedAt;
      // An update of the message (type 7) edits the message the component belongs to.
      if (data.type === 7 && pending.messageId) {
        const message = messages.get(pending.messageId);
        if (message) editMessage(bot, message, objectOf(data.data));
      }
      return { bot, answer: { status: 204 }, ackMs };
    }
    match = /^\/webhooks\/(\d+)\/([^/]+)(\/messages\/@original)?$/.exec(path);
    if (!match) return null;
    const bot = botOfApplication(match[1]!);
    const pending = [...interactions.values()].find((p) => p.token === match![2]);
    if (!bot || !pending || pending.botToken !== bot.token) return null;
    if (!pending.acked) return { bot, answer: error(404, 10015, 'Unknown Webhook') };
    if (match[3] && method === 'PATCH') {
      const original = pending.messageId ? messages.get(pending.messageId) : undefined;
      const message = original ?? storeMessage('0', data);
      if (!pending.messageId) pending.messageId = message.id;
      return { bot, answer: editMessage(bot, message, data) };
    }
    if (!match[3] && method === 'POST') return { bot, answer: { status: 200, body: messageView(bot, storeMessage('0', data)) } };
    return { bot, answer: error(404, 0, '404: Not Found') };
  }

  const record = (bot: BotState, call: SentCall) => {
    bot.calls.push(call);
    for (const wake of waiters) wake();
  };

  async function rest(req: IncomingMessage, path: string): Promise<Answer> {
    const method = req.method ?? 'GET';
    const body = method === 'GET' ? null : await readBody(req);
    const at = Date.now();
    const routed = interactionRoute(method, path, body);
    let bot: BotState | undefined;
    if (routed) bot = routed.bot;
    else if (/^\/(interactions|webhooks)\//.test(path)) return error(404, 10062, 'Unknown interaction');
    else {
      const auth = req.headers.authorization ?? '';
      bot = auth.startsWith('Bot ') ? bots.get(auth.slice(4)) : undefined;
      if (!bot || bot.revoked) return error(401, 0, '401: Unauthorized');
    }
    const index = bot.failures.findIndex((f) => f.path === path && (f.method === undefined || f.method === method));
    let answer: Answer;
    if (index >= 0) {
      const [failure] = bot.failures.splice(index, 1);
      answer = error(failure!.status, failure!.code, failure!.message ?? `fake failure ${failure!.code}`);
      if (failure!.status === 429) {
        const retryAfter = failure!.retryAfter ?? 0.05;
        answer.body = { ...objectOf(answer.body), retry_after: retryAfter, global: false };
        answer.headers = {
          'retry-after': String(retryAfter),
          'x-ratelimit-limit': '1',
          'x-ratelimit-remaining': '0',
          'x-ratelimit-reset-after': String(retryAfter),
          'x-ratelimit-bucket': `fake-${failure!.path}`,
          'x-ratelimit-scope': 'user',
        };
      }
    } else answer = routed ? routed.answer : botRoute(bot, method, path, body);
    if (path !== '/gateway/bot') {
      record(bot, {
        method,
        path,
        body,
        at,
        status: answer.status,
        ...(answer.body === undefined ? {} : { result: answer.body }),
        ...(routed?.ackMs === undefined || index >= 0 ? {} : { ackMs: routed.ackMs }),
      });
    }
    return answer;
  }

  const api: Omit<FakeDiscord, 'url' | 'close'> = {
    registerBot(bot) {
      const existing = bots.get(bot.token);
      if (existing) Object.assign(existing, { ...bot, guilds: [...bot.guilds], revoked: false, closeAfterReady: null });
      else {
        bots.set(bot.token, {
          ...bot,
          guilds: [...bot.guilds],
          calls: [],
          failures: [],
          commands: new Map(),
          sessions: new Map(),
          identifies: 0,
          identifiedAt: [],
          resumes: 0,
          refused: 0,
          revoked: false,
          closeAfterReady: null,
        });
      }
    },
    pushInteraction(token, interaction) {
      const bot = botOf(token);
      if (openSockets(bot) === 0) throw new Error('fake Discord: the bot has no open gateway session');
      const id = snowflake();
      const interactionToken = `itk_${randomBytes(24).toString('base64url')}`;
      const channelId = typeof interaction.channel_id === 'string' ? interaction.channel_id : null;
      const message = objectOf(interaction.message);
      interactions.set(id, {
        botToken: token,
        token: interactionToken,
        dispatchedAt: Date.now(),
        acked: false,
        messageId: typeof message.id === 'string' ? message.id : null,
      });
      dispatch(bot, 'INTERACTION_CREATE', {
        app_permissions: '0',
        locale: 'en-US',
        entitlements: [],
        authorizing_integration_owners: {},
        ...(channelId === null ? {} : { channel: { id: channelId, type: interaction.guild_id === undefined ? 1 : 0 } }),
        application_id: bot.applicationId,
        ...interaction,
        id,
        token: interactionToken,
        version: 1,
      });
      return { id, token: interactionToken };
    },
    sent(token) {
      return [...(bots.get(token)?.calls ?? [])];
    },
    failNext(token, failure) {
      botOf(token).failures.push(failure);
    },
    removeGuild(token, guildId) {
      const bot = botOf(token);
      bot.guilds = bot.guilds.filter((g) => g.id !== guildId);
      dispatch(bot, 'GUILD_DELETE', { id: guildId });
    },
    addGuild(token, guild) {
      const bot = botOf(token);
      if (!bot.guilds.some((g) => g.id === guild.id)) bot.guilds.push(guild);
      dispatch(bot, 'GUILD_CREATE', { id: guild.id, name: guild.name, unavailable: false, member_count: 2, channels: [], members: [], roles: [] });
    },
    revoke(token) {
      const bot = botOf(token);
      bot.revoked = true;
      for (const session of bot.sessions.values()) session.socket?.close(4004, 'Authentication failed.');
    },
    drop(token) {
      for (const session of botOf(token).sessions.values()) session.socket?.close(4000, 'fake drop');
    },
    closeAfterReady(token, code) {
      const bot = botOf(token);
      bot.closeAfterReady = code;
      if (code !== null) for (const session of bot.sessions.values()) session.socket?.close(code, 'fake fatal close');
    },
    sessions(token) {
      const bot = botOf(token);
      return { identifies: bot.identifies, identifiedAt: [...bot.identifiedAt], resumes: bot.resumes, refused: bot.refused, open: openSockets(bot) };
    },
    message(id) {
      const found = messages.get(id);
      return found ? structuredClone(found) : undefined;
    },
    waitFor(token, predicate, ms = 5000) {
      return new Promise((resolve, reject) => {
        const check = () => {
          const found = bots.get(token)?.calls.find(predicate);
          if (!found) return false;
          waiters.delete(check);
          clearTimeout(timer);
          resolve(found);
          return true;
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          const made = (bots.get(token)?.calls ?? []).map((c) => `${c.method} ${c.path} ${c.status}`);
          reject(new Error(`fake Discord: the expected call was not made in time; calls made: ${made.join(', ')}`));
        }, ms);
        if (!check()) waiters.add(check);
      });
    },
  };

  /** The bot of a gateway token, sent with or without the `Bot ` prefix. */
  const tokenOwner = (token: unknown) => (typeof token === 'string' ? bots.get(token.replace(/^Bot /, '')) : undefined);

  /** One gateway socket: HELLO, then IDENTIFY or RESUME, heartbeats acknowledged. */
  function gateway(socket: WebSocket): void {
    let bot: BotState | null = null;
    let session: Session | null = null;
    socket.send(JSON.stringify({ op: 10, d: { heartbeat_interval: HEARTBEAT_MS } }));
    socket.on('message', (raw) => {
      let frame: { op?: unknown; d?: unknown };
      try {
        frame = JSON.parse(String(raw)) as { op?: unknown; d?: unknown };
      } catch {
        socket.close(4002, 'Decode error');
        return;
      }
      const d = objectOf(frame.d);
      switch (frame.op) {
        case 1:
          socket.send(JSON.stringify({ op: 11 }));
          return;
        case 2: {
          const found = tokenOwner(d.token);
          if (!found || found.revoked) {
            if (found) found.refused++;
            socket.close(4004, 'Authentication failed.');
            return;
          }
          bot = found;
          if (session) {
            socket.close(4005, 'Already authenticated.');
            return;
          }
          bot.identifies++;
          bot.identifiedAt.push(Date.now());
          session = { id: randomBytes(16).toString('hex'), seq: 0, events: [], socket };
          bot.sessions.set(session.id, session);
          const ready = {
            v: 10,
            user: user(bot),
            guilds: bot.guilds.map((g) => ({ id: g.id, unavailable: true })),
            session_id: session.id,
            resume_gateway_url: `${origin.replace(/^http/, 'ws')}/gateway`,
            shard: [0, 1],
            application: { id: bot.applicationId, flags: 0 },
          };
          const event = { s: ++session.seq, t: 'READY', d: ready };
          session.events.push(event);
          socket.send(JSON.stringify({ op: 0, ...event }));
          for (const guild of bot.guilds) {
            const created = { s: ++session.seq, t: 'GUILD_CREATE', d: { id: guild.id, name: guild.name, unavailable: false, member_count: 2, channels: [], members: [], roles: [] } };
            session.events.push(created);
            socket.send(JSON.stringify({ op: 0, ...created }));
          }
          const fatal = bot.closeAfterReady;
          if (fatal !== null) setTimeout(() => socket.close(fatal, 'fake fatal close'), 50);
          return;
        }
        case 6: {
          const owner = tokenOwner(d.token);
          const resumed = owner?.sessions.get(String(d.session_id ?? ''));
          if (!owner || owner.revoked || !resumed) {
            socket.send(JSON.stringify({ op: 9, d: false }));
            return;
          }
          bot = owner;
          session = resumed;
          session.socket?.close(4000, 'resumed elsewhere');
          session.socket = socket;
          owner.resumes++;
          const from = typeof d.seq === 'number' ? d.seq : 0;
          for (const event of session.events) if (event.s > from) socket.send(JSON.stringify({ op: 0, ...event }));
          const event = { s: ++session.seq, t: 'RESUMED', d: {} };
          session.events.push(event);
          socket.send(JSON.stringify({ op: 0, ...event }));
          return;
        }
        default:
          return;
      }
    });
    socket.on('close', () => {
      if (session?.socket === socket) session.socket = null;
    });
  }

  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const handle = async () => {
      const controlPath = /^\/__control\/([a-z/]+)$/.exec(url.pathname);
      if (controlPath) {
        const answer = await control(controlPath[1]!, req, url);
        send(res, answer.status, answer.body, answer.headers);
        return;
      }
      if (!url.pathname.startsWith(`${API_PREFIX}/`)) return send(res, 404, { code: 0, message: '404: Not Found' });
      // The client escapes `@original` and `@me`; the routes (and recorded calls) use them as written.
      const answer = await rest(req, decodeURIComponent(url.pathname.slice(API_PREFIX.length)));
      send(res, answer.status, answer.body, answer.headers);
    };
    handle().catch((err: unknown) => send(res, 400, { code: 50109, message: err instanceof Error ? err.message : 'The request body contains invalid JSON.' }));
  });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/gateway') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => gateway(ws));
  });

  async function control(path: string, req: IncomingMessage, url: URL): Promise<Answer> {
    const token = url.searchParams.get('token') ?? '';
    if (req.method === 'GET' && path === 'sent') return { status: 200, body: api.sent(token) };
    if (req.method === 'GET' && path === 'sessions') return bots.has(token) ? { status: 200, body: api.sessions(token) } : { status: 404, body: { error: 'no bot registered for this token' } };
    if (req.method !== 'POST') return { status: 404, body: { error: 'unknown control route' } };
    const body = objectOf(await readBody(req));
    if (path === 'bots') {
      const guilds = Array.isArray(body.guilds) ? body.guilds.map(objectOf) : [];
      const fields = [body.token, body.applicationId, body.userId, body.username];
      if (fields.some((f) => typeof f !== 'string' || f === '') || guilds.some((g) => typeof g.id !== 'string' || typeof g.name !== 'string')) {
        return { status: 400, body: { error: 'token, applicationId, userId, username and guilds [{id, name}] are required' } };
      }
      api.registerBot({
        token: body.token as string,
        applicationId: body.applicationId as string,
        userId: body.userId as string,
        username: body.username as string,
        guilds: guilds.map((g) => ({ id: g.id as string, name: g.name as string })),
      });
      return { status: 204 };
    }
    const botToken = typeof body.token === 'string' ? body.token : '';
    if (!bots.has(botToken)) return { status: 404, body: { error: 'no bot registered for this token' } };
    switch (path) {
      case 'interactions': {
        const interaction = objectOf(body.interaction);
        if (typeof interaction.type !== 'number') return { status: 400, body: { error: 'interaction with a type is required' } };
        try {
          return { status: 200, body: api.pushInteraction(botToken, interaction) };
        } catch (err) {
          return { status: 409, body: { error: err instanceof Error ? err.message : 'not dispatched' } };
        }
      }
      case 'fail':
        if (typeof body.path !== 'string' || typeof body.status !== 'number' || typeof body.code !== 'number') {
          return { status: 400, body: { error: 'path, status and code are required' } };
        }
        api.failNext(botToken, {
          path: body.path,
          status: body.status,
          code: body.code,
          ...(typeof body.message === 'string' ? { message: body.message } : {}),
          ...(typeof body.method === 'string' ? { method: body.method } : {}),
          ...(typeof body.retryAfter === 'number' ? { retryAfter: body.retryAfter } : {}),
        });
        return { status: 204 };
      case 'guilds/remove':
        if (typeof body.guildId !== 'string') return { status: 400, body: { error: 'guildId is required' } };
        api.removeGuild(botToken, body.guildId);
        return { status: 204 };
      case 'guilds/add':
        if (typeof body.id !== 'string' || typeof body.name !== 'string') return { status: 400, body: { error: 'id and name are required' } };
        api.addGuild(botToken, { id: body.id, name: body.name });
        return { status: 204 };
      case 'revoke':
        api.revoke(botToken);
        return { status: 204 };
      case 'drop':
        api.drop(botToken);
        return { status: 204 };
      case 'gateway/close':
        if (body.code !== null && (typeof body.code !== 'number' || !Number.isInteger(body.code) || body.code < 4000 || body.code > 4999)) {
          return { status: 400, body: { error: 'code (4000-4999, or null to stop) is required' } };
        }
        api.closeAfterReady(botToken, body.code === null ? null : (body.code as number));
        return { status: 204 };
      default:
        return { status: 404, body: { error: 'unknown control route' } };
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${port}`;

  return {
    url: origin,
    ...api,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
