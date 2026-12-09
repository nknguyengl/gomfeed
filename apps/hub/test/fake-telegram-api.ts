// A fake Telegram Bot API for tests and the e2e hub: the methods the hub calls, one open long poll
// per token (a second one gets 409 like Telegram), and control routes to register bots, push
// updates and read back every call. Listens on 127.0.0.1 only; never reaches Telegram.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One Bot API call the hub made; `result` is what the fake answered (absent on an error). */
export interface SentCall {
  method: string;
  body: Record<string, unknown>;
  result?: unknown;
}

export interface FakeBotError {
  error_code: number;
  description: string;
  retry_after?: number;
}

export interface FakeTelegram {
  /** Base URL to use as `HUB_TELEGRAM_API_ROOT`. */
  url: string;
  registerBot(token: string, bot: { id: number; username: string }): void;
  /** Queues an update for the token's `getUpdates`; `update_id` is assigned when missing. */
  pushUpdate(token: string, update: Record<string, unknown>): void;
  /** Every call made with the token (getUpdates excluded), in order. */
  sent(token: string): SentCall[];
  /** The next call of `method` with the token fails with `error` (once per call to this). */
  failNext(token: string, method: string, error: FakeBotError): void;
  /** Every later send or edit to the chat fails with 400 "chat not found", as for a deleted account. */
  forgetChat(token: string, chatId: number): void;
  /** getUpdates calls and the 409s among them, for the "one poll per bot" checks. */
  polls(token: string): { calls: number; conflicts: number; open: boolean };
  /** Waits until a call matching `predicate` was made with the token; rejects after `ms`. */
  waitFor(token: string, predicate: (call: SentCall) => boolean, ms?: number): Promise<SentCall>;
  close(): Promise<void>;
}

interface StoredMessage {
  chatId: number;
  text: string;
  markup: string;
}

interface BotState {
  id: number;
  username: string;
  updates: Record<string, unknown>[];
  nextUpdateId: number;
  nextMessageId: number;
  messages: Map<string, StoredMessage>;
  calls: SentCall[];
  failures: Map<string, FakeBotError[]>;
  unknownChats: Set<number>;
  /** The long poll waiting now: answered by `deliver`, or cut short by the client. */
  poll: { offset: number; answer: (updates: Record<string, unknown>[]) => void; closed: () => boolean } | null;
  pollCalls: number;
  conflicts: number;
}

/** A fake long poll waits at most this long, whatever `timeout` the client asked for. */
const MAX_POLL_MS = 1000;

const ok = (result: unknown) => ({ status: 200, body: { ok: true, result } });
const fail = (error_code: number, description: string, retry_after?: number) => ({
  status: error_code,
  body: { ok: false, error_code, description, ...(retry_after !== undefined ? { parameters: { retry_after } } : {}) },
});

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

const markupOf = (body: Record<string, unknown>) => (body.reply_markup === undefined ? '' : JSON.stringify(body.reply_markup));

export async function startFakeTelegram(options: { port?: number } = {}): Promise<FakeTelegram> {
  const bots = new Map<string, BotState>();
  const waiters = new Set<() => void>();

  const botOf = (token: string): BotState => {
    const bot = bots.get(token);
    if (!bot) throw new Error(`fake Telegram: no bot registered for this token`);
    return bot;
  };

  const record = (bot: BotState, call: SentCall) => {
    bot.calls.push(call);
    for (const wake of waiters) wake();
  };

  /** Answers the waiting poll when there is something past its offset. */
  const deliver = (bot: BotState) => {
    const poll = bot.poll;
    if (!poll) return;
    const pending = bot.updates.filter((u) => (u.update_id as number) >= poll.offset);
    if (pending.length === 0) return;
    bot.poll = null;
    poll.answer(pending);
  };

  const message = (bot: BotState, chatId: number, text: string, messageId: number) => ({
    message_id: messageId,
    date: Math.floor(Date.now() / 1000),
    chat: { id: chatId, type: 'private' },
    from: { id: bot.id, is_bot: true, first_name: bot.username, username: bot.username },
    text,
  });

  async function botMethod(bot: BotState, method: string, body: Record<string, unknown>, res: ServerResponse) {
    const queued = bot.failures.get(method);
    const failure = queued?.shift();
    if (failure) {
      if (method !== 'getUpdates') record(bot, { method, body });
      return fail(failure.error_code, failure.description, failure.retry_after);
    }
    if ((method === 'sendMessage' || method.startsWith('editMessage')) && bot.unknownChats.has(Number(body.chat_id))) {
      record(bot, { method, body });
      return fail(400, 'Bad Request: chat not found');
    }
    switch (method) {
      case 'getMe':
        return ok({ id: bot.id, is_bot: true, first_name: bot.username, username: bot.username, can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false });
      case 'deleteWebhook':
      case 'setMyCommands':
        record(bot, { method, body, result: true });
        return ok(true);
      case 'getUpdates': {
        bot.pollCalls++;
        const offset = typeof body.offset === 'number' ? body.offset : 0;
        // Telegram forgets what the client confirmed with `offset`.
        bot.updates = bot.updates.filter((u) => (u.update_id as number) >= offset);
        const timeout = typeof body.timeout === 'number' ? body.timeout : 0;
        if (bot.poll && !bot.poll.closed() && timeout > 0) {
          bot.conflicts++;
          return fail(409, 'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running');
        }
        const ready = bot.updates.filter((u) => (u.update_id as number) >= offset);
        if (ready.length > 0 || timeout === 0) return ok(ready);
        const updates = await new Promise<Record<string, unknown>[]>((resolve) => {
          const timer = setTimeout(() => {
            if (bot.poll?.answer === answer) bot.poll = null;
            resolve([]);
          }, Math.min(timeout * 1000, MAX_POLL_MS));
          const answer = (found: Record<string, unknown>[]) => {
            clearTimeout(timer);
            resolve(found);
          };
          bot.poll = { offset, answer, closed: () => res.destroyed || res.socket === null || res.socket.destroyed };
          // The client gave up (grammY aborts its poll on stop): the slot is free again.
          res.on('close', () => {
            if (bot.poll?.answer === answer) {
              bot.poll = null;
              answer([]);
            }
          });
        });
        return ok(updates);
      }
      case 'sendMessage': {
        const chatId = Number(body.chat_id);
        const text = String(body.text ?? '');
        if (!Number.isSafeInteger(chatId) || text === '') return fail(400, 'Bad Request: chat_id and text are required');
        const id = bot.nextMessageId++;
        bot.messages.set(`${chatId}:${id}`, { chatId, text, markup: markupOf(body) });
        const result = message(bot, chatId, text, id);
        record(bot, { method, body, result });
        return ok(result);
      }
      case 'editMessageText':
      case 'editMessageReplyMarkup': {
        const chatId = Number(body.chat_id);
        const key = `${chatId}:${Number(body.message_id)}`;
        const stored = bot.messages.get(key);
        if (!stored) {
          record(bot, { method, body });
          return fail(400, 'Bad Request: message to edit not found');
        }
        const text = method === 'editMessageText' ? String(body.text ?? '') : stored.text;
        const markup = markupOf(body);
        if (text === stored.text && markup === stored.markup) {
          record(bot, { method, body });
          return fail(400, 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message');
        }
        bot.messages.set(key, { chatId, text, markup });
        const result = message(bot, chatId, text, Number(body.message_id));
        record(bot, { method, body, result });
        return ok(result);
      }
      case 'answerCallbackQuery':
        record(bot, { method, body, result: true });
        return ok(true);
      case 'deleteMessage': {
        const removed = bot.messages.delete(`${Number(body.chat_id)}:${Number(body.message_id)}`);
        if (!removed) {
          record(bot, { method, body });
          return fail(400, 'Bad Request: message to delete not found');
        }
        record(bot, { method, body, result: true });
        return ok(true);
      }
      default:
        return fail(404, 'Not Found');
    }
  }

  const api: Omit<FakeTelegram, 'url' | 'close'> = {
    registerBot(token, bot) {
      if (!bots.has(token)) {
        bots.set(token, {
          ...bot,
          updates: [],
          nextUpdateId: 1,
          nextMessageId: 1,
          messages: new Map(),
          calls: [],
          failures: new Map(),
          unknownChats: new Set(),
          poll: null,
          pollCalls: 0,
          conflicts: 0,
        });
      } else Object.assign(botOf(token), bot);
    },
    pushUpdate(token, update) {
      const bot = botOf(token);
      const updateId = typeof update.update_id === 'number' ? update.update_id : bot.nextUpdateId;
      bot.nextUpdateId = Math.max(bot.nextUpdateId, updateId + 1);
      // A message a user replies to must be known to later edits of the same message.
      bot.updates.push({ ...update, update_id: updateId });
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
      return { calls: bot.pollCalls, conflicts: bot.conflicts, open: bot.poll !== null && !bot.poll.closed() };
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
          reject(new Error('fake Telegram: the expected call was not made in time'));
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
      if (typeof body.id !== 'number' || typeof body.username !== 'string') return { status: 400, body: { error: 'id and username are required' } };
      api.registerBot(token, { id: body.id, username: body.username });
      return { status: 204, body: null };
    }
    if (!bots.has(token)) return { status: 404, body: { error: 'no bot registered for this token' } };
    if (path === 'updates') {
      if (body.update === null || typeof body.update !== 'object') return { status: 400, body: { error: 'update is required' } };
      api.pushUpdate(token, body.update as Record<string, unknown>);
      return { status: 204, body: null };
    }
    if (path === 'fail') {
      if (typeof body.method !== 'string' || typeof body.error_code !== 'number' || typeof body.description !== 'string') {
        return { status: 400, body: { error: 'method, error_code and description are required' } };
      }
      api.failNext(token, body.method, {
        error_code: body.error_code,
        description: body.description,
        ...(typeof body.retry_after === 'number' ? { retry_after: body.retry_after } : {}),
      });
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
      if (!route) return send(res, 404, fail(404, 'Not Found').body);
      const bot = bots.get(decodeURIComponent(route[1]!));
      if (!bot) return send(res, 401, fail(401, 'Unauthorized').body);
      const answer = await botMethod(bot, route[2]!, req.method === 'POST' ? await readJson(req) : Object.fromEntries(url.searchParams), res);
      send(res, answer.status, answer.body);
    };
    handle().catch((err: unknown) => send(res, 400, fail(400, `Bad Request: ${err instanceof Error ? err.message : 'unreadable request'}`).body));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    ...api,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const bot of bots.values()) bot.poll?.answer([]);
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
