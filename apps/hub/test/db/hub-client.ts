import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DynamicModule } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { inject } from 'vitest';
import { createHubApp, type HubAppOptions } from '../../src/app-module.ts';
import { loadRuntimeConfig, type Env, type RuntimeConfig } from '../../src/platform/config.ts';
import { createLogger, type Logger } from '../../src/platform/logger.ts';
import type { MailMessage, Mailer } from '../../src/platform/mail/mailer.ts';

/** The hub's public URL as configured; requests go to 127.0.0.1 but carry this Origin. */
export const HUB_ORIGIN = 'http://hub.test';

export interface TestHub {
  app: NestExpressApplication;
  config: RuntimeConfig;
  /** `http://127.0.0.1:<port>` */
  url: string;
  /** The mail the hub sent, when it runs with mail. */
  mail: FakeMailer | null;
  close(): Promise<void>;
}

/** A fake key of Resend's shape, for hubs that run with mail; not a real credential. */
export const TEST_RESEND_KEY = 're_FakeKeyForTests_0000000000';

/** Stands in for Resend: keeps every mail, or refuses them all while `failing`. */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  failing = false;

  async send(message: MailMessage): Promise<void> {
    if (this.failing) throw new Error('fake transport refused the mail');
    this.sent.push(message);
  }

  /** Mail sent to `to` (case-insensitive), oldest first. */
  to(to: string): MailMessage[] {
    return this.sent.filter((m) => m.to.toLowerCase() === to.toLowerCase());
  }

  /** Waits for a mail to `to` whose subject matches, sent after the `skip` first ones. Sends happen in the background. */
  async waitFor(to: string, subject: RegExp, options: { skip?: number; timeoutMs?: number } = {}): Promise<MailMessage> {
    const deadline = Date.now() + (options.timeoutMs ?? 5000);
    for (;;) {
      const found = this.to(to).filter((m) => subject.test(m.subject))[options.skip ?? 0];
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`no mail to ${to} matching ${subject} in time`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

/** The path and query of the first link in `mail` on the hub's public origin, to request on the test hub. */
export function mailLink(mail: MailMessage): string {
  const match = mail.text.match(/https?:\/\/\S+/);
  if (!match) throw new Error(`no link in mail "${mail.subject}"`);
  const url = new URL(match[0]);
  if (url.origin !== HUB_ORIGIN) throw new Error(`mail link ${url.origin} is not on the hub origin`);
  return `${url.pathname}${url.search}`;
}


export async function testEnv(overrides: Env = {}): Promise<Env> {
  return {
    DATABASE_URL: inject('appUrl'),
    SYSTEM_DATABASE_URL: inject('systemUrl'),
    HUB_KEK: randomBytes(32).toString('base64'),
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
    BETTER_AUTH_URL: HUB_ORIGIN,
    HUB_ARTIFACT_DIR: await mkdtemp(path.join(tmpdir(), 'hub-test-artifacts-')),
    // Every test agent enrolls from 127.0.0.1; the limit has its own test.
    HUB_AGENT_AUTH_LIMIT_PER_MINUTE: '10000',
    // The discard port: a test that forgot the fake Bot API fails at once, never reaching Telegram.
    HUB_TELEGRAM_API_ROOT: 'http://127.0.0.1:9',
    HUB_DISCORD_API_ROOT: 'http://127.0.0.1:9',
    HUB_ZALO_API_ROOT: 'http://127.0.0.1:9',
    // The pool schedule would read other tests' catalog feeds through their fake RSSHub; pool tests turn it on.
    HUB_POOL: 'off',
    HUB_GROUP_DISCOVERY: 'off',
    ...overrides,
  };
}

export interface TestHubOptions {
  env?: Env;
  /** Extra feature modules, e.g. probe routes of a test. */
  modules?: DynamicModule[];
  logger?: Logger;
  /** Collector and LLM seams (fake RSSHub reader, fake hub model, fake provider network). */
  collect?: HubAppOptions['collect'];
  llm?: HubAppOptions['llm'];
  discovery?: HubAppOptions['discovery'];
  siteReading?: HubAppOptions['siteReading'];
  outreach?: HubAppOptions['outreach'];
  /** Telegram bots; off unless a test turns them on (with its own lock key). */
  telegram?: HubAppOptions['telegram'];
  /** Discord bots; off unless a test turns them on (with its own lock key). */
  discord?: HubAppOptions['discord'];
  /** Zalo bots; off unless a test turns them on (with its own lock key). */
  zalo?: HubAppOptions['zalo'];
  /** Runs the hub with mail (a Resend key and sender in its env), sending through this fake. */
  mailer?: FakeMailer;
}

/** A real hub on an ephemeral port: same middleware chain, guards and lifecycle as production. */
export async function startTestHub(options: TestHubOptions = {}): Promise<TestHub> {
  const mailEnv: Env = options.mailer ? { HUB_RESEND_API_KEY: TEST_RESEND_KEY, HUB_MAIL_FROM: 'Gom Feed <no-reply@mail.example.test>' } : {};
  const config = loadRuntimeConfig(await testEnv({ ...mailEnv, ...options.env }));
  const logger = options.logger ?? createLogger({ name: 'hub-test', level: 'fatal' });
  const app = await createHubApp({
    config,
    logger,
    modules: options.modules,
    collect: options.collect,
    llm: options.llm,
    discovery: options.discovery,
    siteReading: options.siteReading,
    outreach: options.outreach,
    telegram: options.telegram ?? false,
    discord: options.discord ?? false,
    zalo: options.zalo ?? false,
    mailer: options.mailer,
  });
  await app.listen(0, '127.0.0.1');
  const address = (app.getHttpServer() as Server).address();
  if (!address || typeof address !== 'object') throw new Error('hub did not bind a port');
  return { app, config, url: `http://127.0.0.1:${address.port}`, mail: config.MAIL ? (options.mailer ?? null) : null, close: () => app.close() };
}

export interface RequestOptions {
  method?: string;
  json?: unknown;
  headers?: Record<string, string>;
}

/**
 * A browser tab of the SPA: keeps cookies and sends JSON with the hub's Origin, as fetch does
 * from the same origin. `headers` can override or drop (empty string) any of them.
 */
export class Browser {
  private readonly cookies = new Map<string, string>();

  constructor(private readonly hub: TestHub) {}

  async request(pathname: string, options: RequestOptions = {}): Promise<Response> {
    const headers = new Headers();
    if (this.cookies.size > 0) headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
    const method = options.method ?? (options.json === undefined ? 'GET' : 'POST');
    if (method !== 'GET' && method !== 'HEAD') headers.set('origin', HUB_ORIGIN);
    if (options.json !== undefined) headers.set('content-type', 'application/json');
    for (const [name, value] of Object.entries(options.headers ?? {})) {
      if (value === '') headers.delete(name);
      else headers.set(name, value);
    }
    const res = await fetch(new URL(pathname, this.hub.url), {
      method,
      headers,
      body: options.json === undefined ? undefined : JSON.stringify(options.json),
      redirect: 'manual',
    });
    for (const cookie of res.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      const eq = pair!.indexOf('=');
      const name = pair!.slice(0, eq);
      const value = pair!.slice(eq + 1);
      if (value === '' || /max-age=0/i.test(cookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return res;
  }

  post(pathname: string, json: unknown = {}, headers?: Record<string, string>): Promise<Response> {
    return this.request(pathname, { json, headers });
  }

  /** GET and parse JSON, failing the test with the body when the status is not 200. */
  async getJson<T = unknown>(pathname: string): Promise<T> {
    const res = await this.request(pathname);
    if (res.status !== 200) throw new Error(`GET ${pathname} → ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  }
}


export const testPassword = () => randomBytes(12).toString('hex');
export const testEmail = (label: string) => `${label}-${randomUUID().slice(0, 8)}@example.test`;

export interface SignedUp {
  browser: Browser;
  email: string;
  password: string;
  userId: string;
}

/** Signs up and leaves the browser signed in: sign-up gives a session, with or without mail. */
export async function signUp(hub: TestHub, label: string): Promise<SignedUp> {
  const browser = new Browser(hub);
  const email = testEmail(label);
  const password = testPassword();
  const res = await browser.post('/api/auth/sign-up/email', { name: label, email, password });
  if (res.status !== 200) throw new Error(`sign-up failed: ${res.status} ${await res.text()}`);
  const body = (await res.json()) as { user: { id: string } };
  return { browser, email, password, userId: body.user.id };
}

/** Creates a workspace the way the SPA does (better-auth), returning its id. */
export async function createWorkspace(browser: Browser, name: string, timezone = 'Asia/Ho_Chi_Minh'): Promise<string> {
  const slug = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomUUID().slice(0, 8)}`;
  const res = await browser.post('/api/auth/organization/create', { name, slug, metadata: { timezone } });
  if (res.status !== 200) throw new Error(`organization/create failed: ${res.status} ${await res.text()}`);
  return ((await res.json()) as { id: string }).id;
}

export interface SseEvent {
  event: string;
  data: string;
}

/** Reads a `text/event-stream` response one event at a time; `next` resolves null at the end. */
export class SseReader {
  private buffer = '';
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();

  constructor(readonly response: Response) {
    this.reader = response.body!.getReader();
  }

  async next(timeoutMs = 5000): Promise<SseEvent | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const end = this.buffer.indexOf('\n\n');
      if (end >= 0) {
        const block = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        const event: SseEvent = { event: 'message', data: '' };
        for (const line of block.split('\n')) {
          if (line.startsWith('event:')) event.event = line.slice(6).trim();
          else if (line.startsWith('data:')) event.data += line.slice(5).trim();
        }
        return event;
      }
      const left = deadline - Date.now();
      if (left <= 0) throw new Error('no server-sent event in time');
      let timer: NodeJS.Timeout | undefined;
      const chunk = await Promise.race([
        this.reader.read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('no server-sent event in time')), left);
        }),
      ]).finally(() => clearTimeout(timer));
      if (chunk.done) return null;
      this.buffer += this.decoder.decode(chunk.value, { stream: true });
    }
  }

  /** The next event that is not a keep-alive ping. */
  async nextData<T = unknown>(timeoutMs = 5000): Promise<T | null> {
    for (;;) {
      const event = await this.next(timeoutMs);
      if (!event) return null;
      if (event.event !== 'ping') return JSON.parse(event.data) as T;
    }
  }

  cancel(): Promise<void> {
    return this.reader.cancel().catch(() => undefined);
  }
}

/** Opens `/api/w/:ws/events` and waits for the response headers. */
export async function openEvents(browser: Browser, workspaceId: string): Promise<SseReader> {
  const res = await browser.request(`/api/w/${workspaceId}/events`, { headers: { accept: 'text/event-stream' } });
  if (res.status !== 200) throw new Error(`events → ${res.status}: ${await res.text()}`);
  return new SseReader(res);
}
