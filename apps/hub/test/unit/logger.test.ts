import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/platform/logger.ts';

// Fake token shapes only; nothing here is a real credential.
const BOT_TOKEN = 'bot123456789:AAFakeTokenForTests_only-xyz';
const LLM_KEY = 'sk-fakeKeyForTests_123';
const FIRECRAWL_KEY = 'fc-00000000fakekeyfortests0000';
const RESEND_KEY = 're_FakeKeyForTests_0000000000';

function capture() {
  const lines: Record<string, unknown>[] = [];
  const raw: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      const text = chunk.toString();
      raw.push(text);
      lines.push(JSON.parse(text) as Record<string, unknown>);
      callback();
    },
  });
  return { logger: createLogger({ destination, level: 'debug' }), lines, raw };
}

/** Shaped like grammY's HttpError: the wrapped fetch error message carries the bot URL. */
class HttpError extends Error {
  readonly error: unknown;
  constructor(message: string, error: unknown) {
    super(message);
    this.name = 'HttpError';
    this.error = error;
  }
}

describe('logger redaction', () => {
  it('redacts authorization nested in request headers', () => {
    const { logger, raw } = capture();
    logger.info({ req: { headers: { authorization: 'Bearer fake-session', cookie: 'sid=fake' } } }, 'request');
    expect(raw.join('')).not.toContain('fake-session');
    expect(raw.join('')).not.toContain('sid=fake');
  });

  it('redacts sensitive keys at any depth', () => {
    const { logger, raw } = capture();
    logger.info({ a: { b: { c: { password: 'pw-fake', apiKey: 'k-fake', authorization: 'Basic fake' } } } });
    const text = raw.join('');
    expect(text).not.toContain('pw-fake');
    expect(text).not.toContain('k-fake');
    expect(text).not.toContain('Basic fake');
  });

  it('scrubs a grammY-style HttpError carrying the bot URL in message, stack and cause', () => {
    const { logger, raw, lines } = capture();
    const inner = new Error(`request to https://api.telegram.org/${BOT_TOKEN}/getMe failed`);
    const err = new HttpError(`Network request for 'getMe' failed! (${inner.message})`, inner);
    err.cause = inner;
    logger.error({ err }, 'telegram call failed');
    const text = raw.join('');
    expect(text).not.toContain(BOT_TOKEN);
    expect(text).not.toContain('AAFakeTokenForTests');
    expect(JSON.stringify(lines[0]?.err)).toContain('[Redacted]');
  });

  it('scrubs secrets in the message string and printf arguments', () => {
    const { logger, raw } = capture();
    logger.warn(`calling with ${LLM_KEY}`);
    logger.warn('url %s', `https://api.telegram.org/${BOT_TOKEN}/send`);
    logger.warn(`scrape refused: Bearer ${FIRECRAWL_KEY}`);
    const text = raw.join('');
    expect(text).not.toContain(LLM_KEY);
    expect(text).not.toContain(FIRECRAWL_KEY);
    expect(text).not.toContain(BOT_TOKEN);
  });

  it('scrubs a Resend key wherever it lands: message, error, nested field', () => {
    const { logger, raw } = capture();
    logger.error({ err: new Error(`resend refused with Bearer ${RESEND_KEY}`) }, 'mail failed');
    logger.warn(`key ${RESEND_KEY} rejected`);
    logger.info({ config: { mail: { key: RESEND_KEY } } });
    const text = raw.join('');
    expect(text).not.toContain(RESEND_KEY);
    expect(text).not.toContain('FakeKeyForTests');
  });

  it('scrubs an API key of the hub itself', () => {
    const { logger, raw } = capture();
    const key = `gfk_${'0'.repeat(32)}_${'a'.repeat(64)}`;
    logger.error({ err: new Error(`refused Bearer ${key}`) }, 'mcp failed');
    expect(raw.join('')).not.toContain('gfk_');
  });

  it('scrubs secrets inside nested strings and arrays', () => {
    const { logger, raw } = capture();
    logger.info({ job: { attempts: [{ note: `failed with ${LLM_KEY}` }] } });
    expect(raw.join('')).not.toContain(LLM_KEY);
  });

  it('keeps ordinary fields and handles cycles', () => {
    const { logger, lines } = capture();
    const cyclic: Record<string, unknown> = { name: 'workspace' };
    cyclic.self = cyclic;
    logger.info({ cyclic, count: 3 }, 'ok');
    expect(lines[0]?.count).toBe(3);
    expect((lines[0]?.cyclic as Record<string, unknown>).name).toBe('workspace');
  });
});
