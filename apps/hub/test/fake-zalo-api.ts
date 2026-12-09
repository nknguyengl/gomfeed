// A fake Zalo Bot API for tests and the e2e hub, shaped like the real one (see the spike report of
// the Zalo channel plan): every answer is HTTP 200, errors carry `error_code` in the body; a long
// poll answers one message, or 408 when nothing came; a second poll on the token cuts the waiting
// one short with the same 408. Control routes register bots, push messages and read back every
// call. Listens on 127.0.0.1 only; never reaches Zalo.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One Bot API call the hub made (getUpdates excluded); `result` is absent on an error. */
export interface ZaloCall {
  method: string;
  body: Record<string, unknown>;
  result?: unknown;
}

export interface FakeZaloError {
  error_code: number;
  description: string;
}

export interface FakeZaloBot {
  id: string;
  accountName: string;
  displayName: string;
}

export interface FakeZalo {
  /** Base URL to use as `HUB_ZALO_API_ROOT`. */
  url: string;
  registerBot(token: string, bot: FakeZaloBot): void;
  /** A person writes to the bot in a private chat (or a group with `chatType`). */
  pushMessage(token: string, message: { chatId: string; text: string; displayName?: string; chatType?: string }): void;
  /** Every call made with the token (getUpdates excluded), in order. */
  sent(token: string): ZaloCall[];
  /** The next call of `method` with the token fails with `error` (once per call to this). */
  failNext(token: string, method: string, error: FakeZaloError): void;
  /** Every later send to the chat fails with 410, as for a chat Zalo does not know. */
  forgetChat(token: string, chatId: string): void;
  /** getUpdates calls, the polls cut short by another, and whether one waits now. */
  polls(token: string): { calls: number; cutShort: number; open: boolean };
  /** Waits until a call matching `predicate` was made with the token; rejects after `ms`. */
  waitFor(token: string, predicate: (call: ZaloCall) => boolean, ms?: number): Promise<ZaloCall>;
  close(): Promise<void>;
}

interface BotState extends FakeZaloBot {
  messages: Record<string, unknown>[];
  calls: ZaloCall[];
  failures: Map<string, FakeZaloError[]>;
  unknownChats: Set<string>;
  nextMessageId: number;
  /** The long poll waiting now: answered by `deliver`, cut short by a newer poll or the client. */
  poll: { answer: (message: Record<string, unknown> | null) => void; closed: () => boolean } | null;
  pollCalls: number;
  cutShort: number;
}

/** A fake long poll waits at most this long, whatever `timeout` the client asked for. */
const MAX_POLL_MS = 1000;

const ok = (result: unknown) => ({ ok: true, result, error_code: 0 });
const fail = (error_code: number, description: string) => ({ ok: false, error_code, description });

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (raw === '') return {};
  const parsed: unknown = JSON.parse(raw);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('body is not a JSON object');
  return parsed as Record<string, unknown>;
}

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

const hex20 = (n: number) => n.toString(16).padStart(20, '0');

export async function startFakeZalo(options: { port?: number } = {}): Promise<FakeZalo> {
  const bots = new Map<string, BotState>();
  const waiters = new Set<() => void>();

  const botOf = (token: string): BotState => {
    const bot = bots.get(token);
    if (!bot) throw new Error('fake Zalo: no bot registered for this token');
    return bot;
  };

  const record = (bot: BotState, call: ZaloCall) => {
    bot.calls.push(call);
    for (const wake of waiters) wake();
  };

  const deliver = (bot: BotState) => {
    const poll = bot.poll;
    if (!poll || bot.messages.length === 0) return;
    bot.poll = null;
    poll.answer(bot.messages.shift()!);
  };

  async function botMethod(bot: BotState, method: string, body: Record<string, unknown>, res: ServerResponse) {
    const failure = bot.failures.get(method)?.shift();
    if (failure) {
      if (method !== 'getUpdates') record(bot, { method, body });
      return fail(failure.error_code, failure.description);
    }
    switch (method) {
      case 'getMe':
        return ok({ id: bot.id, account_name: bot.accountName, account_type: 'BASIC', can_join_groups: true, display_name: bot.displayName });
      case 'getUpdates': {
        bot.pollCalls++;
        // Zalo: a newer poll ends the waiting one at once with 408.
        if (bot.poll && !bot.poll.closed()) {
          bot.cutShort++;
          const previous = bot.poll;
          bot.poll = null;
          previous.answer(null);
        }
        if (bot.messages.length > 0) return ok(bot.messages.shift()!);
        const timeout = Number(body.timeout ?? 0);
        const message = await new Promise<Record<string, unknown> | null>((resolve) => {
          const timer = setTimeout(() => {
            if (bot.poll?.answer === answer) bot.poll = null;
            resolve(null);
          }, Math.min(Math.max(timeout, 0) * 1000, MAX_POLL_MS));
          const answer = (found: Record<string, unknown> | null) => {
            clearTimeout(timer);
            resolve(found);
          };
          bot.poll = { answer, closed: () => res.destroyed || res.socket === null || res.socket.destroyed };
          res.on('close', () => {
            if (bot.poll?.answer === answer) {
              bot.poll = null;
              answer(null);
            }
          });
        });
        return message ? ok(message) : fail(408, 'Request timeout');
      }
      case 'sendMessage': {
        const chatId = typeof body.chat_id === 'string' ? body.chat_id : '';
        const text = typeof body.text === 'string' ? body.text : '';
        if (chatId === '' || bot.unknownChats.has(chatId)) {
          record(bot, { method, body });
          return fail(410, 'The chat_id is invaild');
        }
        if (text === '' || text.length > 2000) {
          record(bot, { method, body });
          return fail(400, 'The text must not exceed 2000 characters');
        }
        const result = { message_id: hex20(bot.nextMessageId++), date: Date.now(), message_type: 'CHAT_TEXT' };
        record(bot, { method, body, result });
        return ok(result);
      }
      default:
        return fail(404, 'Not Found');
    }
  }

  const api: Omit<FakeZalo, 'url' | 'close'> = {
    registerBot(token, bot) {
      if (bots.has(token)) Object.assign(botOf(token), bot);
      else {
        bots.set(token, {
          ...bot,
          messages: [],
          calls: [],
          failures: new Map(),
          unknownChats: new Set(),
          nextMessageId: 1,
          poll: null,
          pollCalls: 0,
          cutShort: 0,
        });
      }
    },
    pushMessage(token, { chatId, text, displayName, chatType }) {
      const bot = botOf(token);
      bot.messages.push({
        message: {
          chat: { id: chatId, chat_type: chatType ?? 'PRIVATE' },
          text,
          message_id: hex20(bot.nextMessageId++),
          date: Date.now(),
          message_type: 'CHAT_TEXT',
          from: { id: chatId, is_bot: false, display_name: displayName ?? `user ${chatId.slice(-4)}` },
        },
        event_name: 'message.text.received',
      });
      deliver(bot);
    },
    sent(token) {
      return [...(bots.get(token)?.calls ?? [])];
    },
    failNext(token, method, error) {
      const bot = botOf(token);
      const queue = bot.failures.get(method) ?? [];
      queue.push(error);
      bot.failures.set(method, queue);
    },
    forgetChat(token, chatId) {
      botOf(token).unknownChats.add(chatId);
    },
    polls(token) {
      const bot = botOf(token);
      return { calls: bot.pollCalls, cutShort: bot.cutShort, open: bot.poll !== null && !bot.poll.closed() };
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
          reject(new Error('fake Zalo: the expected call was not made in time'));
        }, ms);
        if (!check()) waiters.add(check);
      });
    },
  };

  async function control(path: string, req: IncomingMessage, url: URL): Promise<{ status: number; body: unknown }> {
    if (req.method === 'GET' && path === 'sent') return { status: 200, body: api.sent(url.searchParams.get('token') ?? '') };
    if (req.method !== 'POST') return { status: 404, body: { error: 'unknown control route' } };
    const body = await readJson(req);
    const token = typeof body.token === 'string' ? body.token : '';
    if (path === 'bots') {
      if (typeof body.id !== 'string' || typeof body.displayName !== 'string') return { status: 400, body: { error: 'id and displayName are required' } };
      api.registerBot(token, { id: body.id, displayName: body.displayName, accountName: typeof body.accountName === 'string' ? body.accountName : `bot.${body.id.slice(-4)}` });
      return { status: 204, body: null };
    }
    if (!bots.has(token)) return { status: 404, body: { error: 'no bot registered for this token' } };
    if (path === 'messages') {
      if (typeof body.chatId !== 'string' || typeof body.text !== 'string') return { status: 400, body: { error: 'chatId and text are required' } };
      api.pushMessage(token, { chatId: body.chatId, text: body.text });
      return { status: 204, body: null };
    }
    if (path === 'fail') {
      if (typeof body.method !== 'string' || typeof body.error_code !== 'number' || typeof body.description !== 'string') {
        return { status: 400, body: { error: 'method, error_code and description are required' } };
      }
      api.failNext(token, body.method, { error_code: body.error_code, description: body.description });
      return { status: 204, body: null };
    }
    return { status: 404, body: { error: 'unknown control route' } };
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const handle = async () => {
      const controlPath = /^\/__control\/([a-z]+)$/.exec(url.pathname);
      if (controlPath) {
        const answer = await control(controlPath[1]!, req, url);
        if (answer.status === 204) {
          res.writeHead(204);
          res.end();
        } else send(res, answer.status, answer.body);
        return;
      }
      const route = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(url.pathname);
      if (!route) return send(res, 404, fail(404, 'Not Found'));
      const bot = bots.get(decodeURIComponent(route[1]!));
      // Zalo answers a rejected token with HTTP 200 too.
      if (!bot) return send(res, 200, fail(401, 'Unauthorized'));
      send(res, 200, await botMethod(bot, route[2]!, req.method === 'POST' ? await readJson(req) : {}, res));
    };
    handle().catch((err: unknown) => send(res, 200, fail(400, `Bad Request: ${err instanceof Error ? err.message : 'unreadable request'}`)));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    ...api,
    close: () =>
      new Promise<void>((resolve) => {
        for (const bot of bots.values()) bot.poll?.answer(null);
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
