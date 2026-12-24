import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { PostAccount } from '@gomfeed/contracts';
import { GrammyError, HttpError } from 'grammy';
import { describe, expect, it } from 'vitest';
import { CALLBACK_DATA_MAX, callbackKey, decodeCallback, encodeCallback, type CallbackPayload } from '../../src/modules/approval/adapters/telegram/callback-data.ts';
import {
  defaultAccount,
  escapeHtml,
  MESSAGE_MAX,
  renderAccountChoice,
  renderCard,
  renderEditPrompt,
  renderRevoked,
  type CardLead,
  type CardRecipient,
  type InlineButton,
} from '../../src/modules/approval/adapters/telegram/card-render.ts';
import { LeaderLock, type LockClient } from '../../src/modules/approval/adapters/telegram/leader-lock.ts';
import { telegramErrorText } from '../../src/modules/approval/adapters/telegram/telegram-api.ts';
import { FailureWindow } from '../../src/modules/approval/adapters/telegram/telegram-updates.ts';
import { generateLinkCode, hashLinkCode, linkCodeKey, normalizeLinkCode } from '../../src/modules/identity/app/link-codes.ts';
import { createLogger } from '../../src/platform/logger.ts';

const kek = randomBytes(32);
const ws = randomUUID();
const chat = '123456789';
const botId = '7000000001';
const leadId = randomUUID();
const accountId = randomUUID();

describe('telegram callback data', () => {
  const key = callbackKey(kek, ws);
  const payloads: CallbackPayload[] = [
    { action: 'approve', leadId, version: 7, accountId },
    { action: 'skip', leadId, version: 1 },
    { action: 'edit', leadId, version: 0xffff_ffff },
    { action: 'accounts', leadId, version: 3 },
    { action: 'back', leadId, version: 3 },
  ];

  it('round-trips every action within Telegram’s 64 characters', () => {
    for (const payload of payloads) {
      const data = encodeCallback(key, payload, chat, botId);
      expect(data.length).toBeLessThanOrEqual(CALLBACK_DATA_MAX);
      expect(decodeCallback(key, data, chat, botId)).toEqual(payload);
    }
  });

  it('refuses a button with any byte changed, cut short or extended', () => {
    const data = encodeCallback(key, payloads[0]!, chat, botId);
    const bytes = Buffer.from(data, 'base64url');
    for (let i = 0; i < bytes.length; i++) {
      const changed = Buffer.from(bytes);
      changed[i] = changed[i]! ^ 0x01;
      expect(decodeCallback(key, changed.toString('base64url'), chat, botId)).toBeNull();
    }
    expect(decodeCallback(key, data.slice(0, -1), chat, botId)).toBeNull();
    expect(decodeCallback(key, bytes.subarray(0, bytes.length - 1).toString('base64url'), chat, botId)).toBeNull();
    expect(decodeCallback(key, `${data}A`, chat, botId)).toBeNull();
    expect(decodeCallback(key, '', chat, botId)).toBeNull();
    expect(decodeCallback(key, 'not base64!', chat, botId)).toBeNull();
  });

  it('refuses a button sent to another chat, by another bot, or signed for another workspace', () => {
    const data = encodeCallback(key, payloads[1]!, chat, botId);
    expect(decodeCallback(key, data, '123456780', botId)).toBeNull();
    expect(decodeCallback(key, data, chat, '7000000002')).toBeNull();
    expect(decodeCallback(callbackKey(kek, randomUUID()), data, chat, botId)).toBeNull();
    expect(decodeCallback(callbackKey(randomBytes(32), ws), data, chat, botId)).toBeNull();
  });

  it('never signs an approve without its account, nor an account on another action', () => {
    expect(() => encodeCallback(key, { action: 'approve', leadId, version: 1 }, chat, botId)).toThrow();
    expect(() => encodeCallback(key, { action: 'skip', leadId, version: 1, accountId }, chat, botId)).toThrow();
    expect(() => encodeCallback(key, { action: 'skip', leadId: 'nope', version: 1 }, chat, botId)).toThrow();
  });
});

describe('telegram link codes', () => {
  it('generates 8 Crockford characters that normalize to themselves', () => {
    for (let i = 0; i < 50; i++) {
      const code = generateLinkCode();
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
      expect(normalizeLinkCode(code)).toBe(code);
    }
  });

  it('folds case, spaces, dashes and look-alike letters', () => {
    expect(normalizeLinkCode(' abcd-efgh ')).toBe('ABCDEFGH');
    expect(normalizeLinkCode('oOiI lL12')).toBe('00111112');
    expect(normalizeLinkCode('ABCDEFG')).toBeNull();
    expect(normalizeLinkCode('ABCDEFGHJ')).toBeNull();
    expect(normalizeLinkCode('ABCDEFGU')).toBeNull();
  });

  it('binds the stored hash to the workspace and the channel', () => {
    const key = linkCodeKey(kek);
    const hash = hashLinkCode(key, ws, 'telegram', 'ABCDEFGH');
    expect(hashLinkCode(key, ws, 'telegram', 'ABCDEFGH')).toBe(hash);
    expect(hashLinkCode(key, randomUUID(), 'telegram', 'ABCDEFGH')).not.toBe(hash);
    expect(hashLinkCode(key, ws, 'discord', 'ABCDEFGH')).not.toBe(hash);
    expect(hashLinkCode(linkCodeKey(randomBytes(32)), ws, 'telegram', 'ABCDEFGH')).not.toBe(hash);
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
    author: 'Jane <Doe>',
    postText: 'Looking for a <b>tool</b> & tips',
    postUrl: 'https://facebook.com/post/1',
    draftText: 'Try this one',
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

const signed: CallbackPayload[] = [];
const context = (webUrl = 'https://hub.example/w/ws/leads/1') => ({
  webUrl,
  sign: (payload: CallbackPayload) => {
    signed.push(payload);
    return `cb:${payload.action}:${payload.accountId ?? ''}`;
  },
});
const texts = (keyboard: InlineButton[][] | null) => (keyboard ?? []).flat().map((button) => button.text);

describe('telegram card render', () => {
  it('escapes everything taken from the post, the author and the draft', () => {
    const card = renderCard(lead({ draftText: '<script>&' }), recipient(), context());
    expect(card.text).toContain('Jane &lt;Doe&gt;');
    expect(card.text).toContain('&lt;b&gt;tool&lt;/b&gt; &amp; tips');
    expect(card.text).toContain('&lt;script&gt;&amp;');
    expect(card.text).not.toContain('<script>');
    expect(escapeHtml('"a"')).toBe('&quot;a&quot;');
  });

  it('offers approve with the default account, skip and edit, and a web button on https', () => {
    const card = renderCard(lead(), recipient(), context());
    expect(texts(card.keyboard)).toEqual(['Approve · @page', 'Skip', 'Edit', 'Open on web']);
    expect(card.keyboard?.at(-1)?.[0]).toEqual({ text: 'Open on web', url: 'https://hub.example/w/ws/leads/1' });
  });

  it('puts an http link in the text: Telegram refuses such URL buttons', () => {
    const card = renderCard(lead(), recipient(), context('http://localhost:3100/w/ws/leads/1'));
    expect(card.text).toContain('Open on web: http://localhost:3100/w/ws/leads/1');
    expect(card.keyboard?.flat().some((button) => 'url' in button)).toBe(false);
  });

  it('prefers the auto-post account, else the only one, else asks', () => {
    const a = account('a');
    const b = account('b');
    expect(defaultAccount([a, b], b.id)).toBe(b);
    expect(defaultAccount([a], null)).toBe(a);
    expect(defaultAccount([a, b], null)).toBeNull();
    expect(defaultAccount([a, b], randomUUID())).toBeNull();
    const several = renderCard(lead(), recipient({ accounts: [a, b], defaultAccount: null }), context());
    expect(texts(several.keyboard)).toEqual(['Skip', 'Edit', 'Other account…', 'Open on web']);
  });

  it('lists the accounts with back, at most six', () => {
    const accounts = Array.from({ length: 8 }, (_, i) => account(`acc${i}`));
    const card = renderAccountChoice(lead(), recipient({ accounts, defaultAccount: null }), context());
    expect(texts(card.keyboard)).toEqual([...accounts.slice(0, 6).map((a) => `Approve · @${a.handle}`), 'Back']);
  });

  it('shows no buttons on a decided lead, or one held by someone else', () => {
    expect(renderCard(lead({ status: 'approved' }), recipient(), context()).keyboard).toBeNull();
    expect(renderCard(lead({ status: 'skipped' }), recipient(), context()).keyboard).toBeNull();
    const held = renderCard(lead({ assigneeMemberId: randomUUID(), assigneeName: 'Bob' }), recipient(), context());
    expect(held.keyboard).toBeNull();
    expect(held.text).toContain('Held by Bob');
    const takeOver = renderCard(lead({ assigneeMemberId: randomUUID(), assigneeName: 'Bob' }), recipient({ mayTakeOver: true }), context());
    expect(texts(takeOver.keyboard)).toContain('Skip');
  });

  it('gives a member without approve or edit rights no buttons', () => {
    expect(renderCard(lead(), recipient({ canApprove: false, canEdit: false, accounts: [] }), context()).keyboard).toBeNull();
    const editor = renderCard(lead(), recipient({ canApprove: false, accounts: [] }), context());
    expect(texts(editor.keyboard)).toEqual(['Edit', 'Open on web']);
  });

  it('notes a missing account instead of an approve button', () => {
    const card = renderCard(lead(), recipient({ accounts: [], defaultAccount: null }), context());
    expect(card.text).toContain('No account you may post with on facebook');
    expect(texts(card.keyboard)).not.toContain('Approve · @page');
  });

  it('stays within Telegram’s message limit, whatever the draft', () => {
    const huge = '&<>'.repeat(5000);
    const card = renderCard(lead({ draftText: huge, postText: huge, author: huge }), recipient(), context());
    expect(card.text.length).toBeLessThanOrEqual(MESSAGE_MAX);
    expect(renderEditPrompt(lead({ draftText: huge })).length).toBeLessThanOrEqual(MESSAGE_MAX);
    expect(renderEditPrompt(lead({ draftText: 'x'.repeat(5000) })).length).toBeLessThanOrEqual(MESSAGE_MAX);
  });

  it('says an assistant wrote the draft, and offers approve only when the card shows all of it', () => {
    const short = renderCard(lead({ draftNeedsReview: true }), recipient(), context());
    expect(short.text).toContain('Draft (edited by AI, not reviewed yet):');
    expect(texts(short.keyboard)).toContain('Approve · @page');

    // Too long, or dropped by the card because escaping makes it too long.
    for (const draftText of ['x'.repeat(4000), '&'.repeat(900)]) {
      const long = lead({ draftText, draftNeedsReview: true });
      const card = renderCard(long, recipient(), context());
      expect(texts(card.keyboard)).toEqual(['Skip', 'Edit', 'Open on web']);
      expect(card.text).toContain('open it on the web to approve');
      expect(texts(renderAccountChoice(long, recipient(), context()).keyboard)).toEqual(['Skip', 'Edit', 'Open on web']);
      expect(texts(renderCard({ ...long, draftNeedsReview: false }, recipient(), context()).keyboard)).toContain('Approve · @page');
    }
    // A failed post has no other button left: the link stays.
    const failed = renderCard(lead({ status: 'failed', draftText: 'x'.repeat(4000), draftNeedsReview: true }), recipient(), context());
    expect(texts(failed.keyboard)).toEqual(['Open on web']);
  });

  it('shows whole every assistant draft it lets a member approve', () => {
    const noisy = '<"&>'.repeat(200);
    for (let n = 1; n <= 3000; n += 37) {
      const card = renderCard(lead({ draftText: 'é"'.repeat(n), draftNeedsReview: true, author: noisy, postText: noisy, assigneeName: noisy, assigneeMemberId: memberId }), recipient(), context());
      if (texts(card.keyboard).some((text) => text.startsWith('Approve'))) expect(card.text).toContain(`<blockquote>${'é&quot;'.repeat(n)}</blockquote>`);
    }
  });

  it('takes the buttons off a revoked card', () => {
    const revoked = renderRevoked(lead(), 'https://hub.example/w/ws/leads/1');
    expect(revoked.keyboard).toBeNull();
    expect(revoked.text).toContain('This link was removed.');
    expect(renderRevoked(null, 'https://hub.example').text).toBe('<i>This link was removed.</i>');
  });
});

describe('telegram error text', () => {
  const token = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

  it('removes the token from a network failure carrying the request URL', () => {
    const cause = new Error(`request to https://bot-api.test/bot${token}/sendMessage failed, reason: ECONNRESET`);
    const err = new HttpError(`Network request for 'sendMessage' failed! https://bot-api.test/bot${token}/sendMessage`, cause);
    const text = telegramErrorText(err, token);
    expect(text).not.toContain(token);
    expect(text).not.toContain('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw');
    expect(text).toContain('network:');
    // Without the token at hand, the bot URL pattern still goes.
    expect(telegramErrorText(err)).not.toContain('AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw');
  });

  it('keeps Telegram’s description of an API error, at most 500 characters', () => {
    const err = new GrammyError("Call to 'sendMessage' failed!", { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }, 'sendMessage', {});
    expect(telegramErrorText(err, token)).toBe('403: Forbidden: bot was blocked by the user');
    expect(telegramErrorText(new Error('x'.repeat(2000))).length).toBe(500);
  });

  it('removes a token Telegram echoes back, even when the caller does not know it', () => {
    const err = new GrammyError("Call to 'sendMessage' failed!", { ok: false, error_code: 401, description: `Unauthorized: invalid token ${token}` }, 'sendMessage', {});
    expect(telegramErrorText(err)).toBe('401: Unauthorized: invalid token [redacted]');
  });
});

describe('telegram failure window', () => {
  it('counts failures within the window only', () => {
    let now = 0;
    const window = new FailureWindow(5, 10 * 60_000, 100, () => now);
    for (let i = 0; i < 5; i++) {
      expect(window.exhausted('chat')).toBe(false);
      window.record('chat');
    }
    expect(window.exhausted('chat')).toBe(true);
    expect(window.exhausted('other')).toBe(false);
    now += 10 * 60_000 + 1;
    expect(window.exhausted('chat')).toBe(false);
  });

  it('keeps at most maxKeys keys', () => {
    const window = new FailureWindow(1, 60_000, 2);
    window.record('a');
    window.record('b');
    window.record('c');
    expect(window.exhausted('a')).toBe(false);
    expect(window.exhausted('c')).toBe(true);
  });
});

/** A `pg.Client` stand-in: the lock is free unless `locked`, and the test ends the connection. */
class FakeLockClient extends EventEmitter implements LockClient {
  queries: string[] = [];
  ended = false;
  /** The connection stops answering (a network black hole): queries and `end` never settle. */
  hung = false;
  /** Queries fail at once, as with pg's own query timeout. */
  failing = false;
  constructor(private readonly free: () => boolean) {
    super();
  }
  async connect(): Promise<void> {}
  async query(text: string): Promise<{ rows: Record<string, unknown>[] }> {
    if (this.ended) throw new Error('connection ended');
    this.queries.push(text);
    if (this.hung) return new Promise(() => undefined);
    if (this.failing) throw new Error('Query read timeout');
    if (text.includes('pg_try_advisory_lock')) return { rows: [{ locked: this.free() }] };
    return { rows: [] };
  }
  async end(): Promise<void> {
    if (this.hung) return new Promise(() => undefined);
    this.ended = true;
  }
  drop(): void {
    this.ended = true;
    this.emit('end');
  }
}

const until = async (check: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

describe('telegram leader lock', () => {
  const logger = createLogger({ name: 'leader-lock-test', level: 'fatal' });

  it('stops the bots the moment its connection ends, then leads again on a new one', async () => {
    const clients: FakeLockClient[] = [];
    const events: string[] = [];
    const notified: string[] = [];
    const lock = new LeaderLock({
      connect: () => {
        const client = new FakeLockClient(() => true);
        clients.push(client);
        return client;
      },
      key: 'test-lock',
      channel: 'hub_telegram',
      retryMs: 20,
      pingMs: 10,
      queryTimeoutMs: 1000,
      stopTimeoutMs: 1000,
      logger,
      onAcquired: async () => {
        events.push('acquired');
      },
      onLost: async () => {
        events.push('lost');
      },
      onNotify: (payload) => notified.push(payload),
    });
    lock.start();
    await until(() => lock.leading);
    expect(clients[0]!.queries).toContain('listen hub_telegram');
    clients[0]!.emit('notification', { channel: 'hub_telegram', payload: ws });
    clients[0]!.emit('notification', { channel: 'other', payload: 'x' });
    expect(notified).toEqual([ws]);

    clients[0]!.drop();
    await until(() => events.length >= 2);
    expect(events.slice(0, 2)).toEqual(['acquired', 'lost']);
    await until(() => clients.length >= 2 && lock.leading);
    expect(events[2]).toBe('acquired');

    await lock.stop();
    expect(lock.leading).toBe(false);
    expect(events.at(-1)).toBe('lost');
    const last = clients.at(-1)!;
    expect(last.queries.some((q) => q.includes('pg_advisory_unlock'))).toBe(true);
    expect(last.ended).toBe(true);
  });

  it('keeps trying while another process holds the lock, and never calls the bots', async () => {
    let attempts = 0;
    let acquired = false;
    const lock = new LeaderLock({
      connect: () => {
        attempts++;
        return new FakeLockClient(() => false);
      },
      key: 'test-lock',
      channel: 'hub_telegram',
      retryMs: 10,
      pingMs: 10,
      queryTimeoutMs: 1000,
      stopTimeoutMs: 1000,
      logger,
      onAcquired: async () => {
        acquired = true;
      },
      onLost: async () => undefined,
      onNotify: () => undefined,
    });
    lock.start();
    await until(() => attempts >= 3);
    await lock.stop();
    expect(acquired).toBe(false);
    expect(lock.leading).toBe(false);
  });

  it('treats a connection that stops answering as lost, and stops within its bound while it hangs', async () => {
    const clients: FakeLockClient[] = [];
    const events: string[] = [];
    const lock = new LeaderLock({
      connect: () => {
        const client = new FakeLockClient(() => clients.length === 1);
        clients.push(client);
        return client;
      },
      key: 'test-lock',
      channel: 'hub_telegram',
      retryMs: 20,
      pingMs: 20,
      queryTimeoutMs: 100,
      stopTimeoutMs: 300,
      logger,
      onAcquired: async () => {
        events.push('acquired');
      },
      onLost: async () => {
        events.push('lost');
      },
      onNotify: () => undefined,
    });
    lock.start();
    await until(() => lock.leading);
    const hungAt = Date.now();
    clients[0]!.hung = true;
    // No error and no end from the connection: only the unanswered liveness query tells.
    await until(() => events.includes('lost'), 1000);
    expect(Date.now() - hungAt).toBeLessThan(600);
    expect(lock.leading).toBe(false);
    // The old session may still hold the lock on the server: it is not given back over the dead
    // connection, and the next attempts (refused) never lead.
    expect(clients[0]!.queries.some((q) => q.includes('pg_advisory_unlock'))).toBe(false);
    await until(() => clients.length >= 2);
    expect(events).toEqual(['acquired', 'lost']);

    // Stopping is bounded even while a connection hangs.
    clients.at(-1)!.hung = true;
    const stopAt = Date.now();
    await lock.stop();
    expect(Date.now() - stopAt).toBeLessThan(1000);
  });

  it('treats a failed liveness query as a lost connection: no unlock over it', async () => {
    const clients: FakeLockClient[] = [];
    const events: string[] = [];
    const lock = new LeaderLock({
      connect: () => {
        const client = new FakeLockClient(() => clients.length === 1);
        clients.push(client);
        return client;
      },
      key: 'test-lock',
      channel: 'hub_telegram',
      retryMs: 20,
      pingMs: 20,
      queryTimeoutMs: 1000,
      stopTimeoutMs: 1000,
      logger,
      onAcquired: async () => {
        events.push('acquired');
      },
      onLost: async () => {
        events.push('lost');
      },
      onNotify: () => undefined,
    });
    lock.start();
    await until(() => lock.leading);
    clients[0]!.failing = true;
    await until(() => events.includes('lost'));
    await until(() => clients[0]!.ended);
    expect(clients[0]!.queries.some((q) => q.includes('pg_advisory_unlock'))).toBe(false);
    await lock.stop();
  });
});
